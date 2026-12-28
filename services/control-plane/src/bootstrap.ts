import 'reflect-metadata'
import { type Writable } from 'node:stream'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import {
  createLogger,
  createRequestContextStore,
  redactSensitiveText,
  type RequestContextStore,
  type StructuredLogger,
} from '@secure-home/logging'

import { ControlPlaneModule } from './app.module.js'
import {
  type ControlPlaneConfig,
  ControlPlaneConfigSchema,
  parseControlPlaneConfig,
} from './config/index.js'
import { type HealthService } from './health/index.js'
import {
  type FastifyHookTarget,
  ProblemDetailsFilter,
  registerRequestContextHooks,
} from './http/index.js'
import { NestStructuredLogger } from './logging/index.js'
import { CONTROL_PLANE_TOKENS } from './tokens.js'

export interface CreateControlPlaneOptions {
  readonly config?: ControlPlaneConfig
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly logDestination?: Writable
  readonly silentLogs?: boolean
}

export interface ControlPlaneRuntime {
  readonly app: NestFastifyApplication
  readonly config: ControlPlaneConfig
  readonly logger: StructuredLogger
  readonly contextStore: RequestContextStore
  readonly healthService: HealthService
}

export interface RunningControlPlane extends ControlPlaneRuntime {
  readonly address: string
  readonly port: number
  readonly url: string
  close(reason?: string): Promise<void>
}

export async function createControlPlaneApp(
  options: CreateControlPlaneOptions = {},
): Promise<ControlPlaneRuntime> {
  const config =
    options.config !== undefined
      ? ControlPlaneConfigSchema.parse(options.config)
      : parseControlPlaneConfig(options.env ?? {})
  const contextStore = createRequestContextStore()
  const logger =
    options.silentLogs === true
      ? createLogger({
          service: config.serviceName,
          environment: config.environment,
          level: config.logLevel,
          contextStore,
          silent: true,
        })
      : createLogger({
          service: config.serviceName,
          environment: config.environment,
          level: config.logLevel,
          contextStore,
          destination: options.logDestination ?? process.stdout,
        })

  const adapter = new FastifyAdapter({ logger: false, exposeHeadRoutes: false })
  const nestLogger = new NestStructuredLogger(logger.child({ component: 'nestjs' }))

  let app: NestFastifyApplication
  try {
    // abortOnError: false ensures NestJS rejects this promise on initialization
    // failure rather than calling process.exit(1) directly, so we can log the
    // failure, flush/close Winston cleanly, and let the caller exit controlled.
    app = await NestFactory.create<NestFastifyApplication>(
      ControlPlaneModule.register({ config, logger, contextStore }),
      adapter,
      {
        logger: nestLogger,
        abortOnError: false,
      },
    )
  } catch (error) {
    logger.error('control_plane.bootstrap.failed', {
      error: error instanceof Error ? error : redactSensitiveText(String(error)),
    })
    await logger.close()
    throw error
  }

  const fastifyInstance = app.getHttpAdapter().getInstance() as unknown as FastifyHookTarget
  registerRequestContextHooks(fastifyInstance, contextStore, logger.child({ component: 'http' }))
  app.useGlobalFilters(new ProblemDetailsFilter(logger.child({ component: 'http' }), contextStore))

  const healthService = app.get<HealthService>(CONTROL_PLANE_TOKENS.healthService)

  return {
    app,
    config,
    logger,
    contextStore,
    healthService,
  }
}

export async function startControlPlane(
  options: CreateControlPlaneOptions = {},
): Promise<RunningControlPlane> {
  const runtime = await createControlPlaneApp(options)
  const { app, config, logger, healthService } = runtime

  try {
    await app.listen(config.port, config.host)
  } catch (error) {
    healthService.setLifecycleState('stopped')
    logger.error('control_plane.start.failed', {
      host: config.host,
      port: config.port,
      error: error instanceof Error ? error : redactSensitiveText(String(error)),
    })
    await app.close().catch(() => undefined)
    await logger.close()
    throw error
  }

  const serverAddress = app.getHttpServer().address()
  const boundPort =
    typeof serverAddress === 'object' && serverAddress !== null ? serverAddress.port : config.port
  const boundHost =
    typeof serverAddress === 'object' && serverAddress !== null
      ? serverAddress.address
      : config.host
  const formattedHost = boundHost.includes(':') ? `[${boundHost}]` : boundHost
  const url = `http://${formattedHost}:${String(boundPort)}`

  healthService.setLifecycleState('ready')
  logger.info('control_plane.started', {
    host: boundHost,
    port: boundPort,
    url,
    environment: config.environment,
  })

  let shutdownPromise: Promise<void> | undefined
  const close = (reason = 'requested'): Promise<void> => {
    if (shutdownPromise !== undefined) {
      return shutdownPromise
    }
    shutdownPromise = (async () => {
      healthService.setLifecycleState('draining')
      logger.info('control_plane.shutdown.started', {
        reason,
        timeoutMs: config.shutdownTimeoutMs,
      })

      let timeoutHandle: ReturnType<typeof setTimeout> | undefined
      const appClosePromise = app.close()
      // Prevent late rejection from app.close() after a timeout win from
      // becoming an UnhandledPromiseRejection.
      appClosePromise.catch(() => undefined)

      let shutdownError: unknown
      let failed = false
      try {
        await Promise.race([
          appClosePromise,
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => {
              reject(
                new Error(`Control-plane shutdown exceeded ${String(config.shutdownTimeoutMs)}ms`),
              )
            }, config.shutdownTimeoutMs)
            timeoutHandle.unref()
          }),
        ])
      } catch (error) {
        failed = true
        shutdownError = error
      } finally {
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle)
        }
        healthService.setLifecycleState('stopped')
        if (failed) {
          logger.error('control_plane.shutdown.failed', {
            reason,
            error:
              shutdownError instanceof Error
                ? shutdownError
                : redactSensitiveText(String(shutdownError)),
          })
        } else {
          logger.info('control_plane.shutdown.completed', { reason })
        }
        await logger.close()
      }

      if (failed) {
        throw shutdownError
      }
    })()

    return shutdownPromise
  }

  return {
    ...runtime,
    address: boundHost,
    port: boundPort,
    url,
    close,
  }
}

export interface SignalHandlerOptions {
  readonly signals?: readonly NodeJS.Signals[]
  readonly onExit?: (code: number) => void
}

/**
 * Registers idempotent POSIX signal handlers (`SIGINT`, `SIGTERM`) that detach
 * immediately once triggered, drain the Fastify server, flush Winston logs,
 * and invoke `onExit` at most once.
 */
export function attachSignalHandlers(
  running: RunningControlPlane,
  options: SignalHandlerOptions = {},
): () => void {
  const signals: readonly NodeJS.Signals[] = options.signals ?? ['SIGINT', 'SIGTERM']
  const exitCallback =
    options.onExit ??
    ((code: number) => {
      process.exitCode = code
    })

  const listeners = new Map<NodeJS.Signals, () => void>()
  let triggered = false
  let exited = false

  const detach = (): void => {
    for (const [signal, handler] of listeners) {
      process.off(signal, handler)
    }
    listeners.clear()
  }

  const exitOnce = (code: number): void => {
    if (exited) {
      return
    }
    exited = true
    exitCallback(code)
  }

  for (const signal of signals) {
    const handler = (): void => {
      if (triggered) {
        return
      }
      triggered = true
      detach()
      void running
        .close(signal)
        .then(() => {
          exitOnce(0)
        })
        .catch(() => {
          exitOnce(1)
        })
    }
    listeners.set(signal, handler)
    process.on(signal, handler)
  }

  return detach
}
