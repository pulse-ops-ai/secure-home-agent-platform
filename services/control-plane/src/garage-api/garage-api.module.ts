/**
 * NestJS module composition and opt-in governed runtime factory for
 * `GET /v1/garage/doors/{doorId}/state` (GitHub Issue #35).
 *
 * - Default `GarageApiModule` integrates seamlessly into default fail-closed
 *   `ControlPlaneModule` bootstrap (zero sockets opened, zero secrets read,
 *   fail-closed `UnconfiguredIdentityBoundary` & `FailClosedHouseholdAuthorizationPort`).
 * - Opt-in `GarageApiModule.forGoverned(...)`, `createGovernedControlPlaneApp(...)`,
 *   and `startGovernedControlPlane(...)` compose `#32` (`VerifiedIdentityBoundary`),
 *   `#33` (`OpenFgaReferenceAuthorizationAdapter` or custom `HouseholdAuthorizationPort`),
 *   `#30` (`HouseholdTopology`), `#29`/`#31` (`GarageDoorStateService` +
 *   `GarageDoorSubstrateReader`), and `#34` (`BufferedHouseholdAuditSink` +
 *   `HouseholdAuditTrace`) on one NestJS/Fastify server.
 */
import 'reflect-metadata'
import { type Writable } from 'node:stream'
import { type DynamicModule, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import {
  createLogger,
  createRequestContextStore,
  redactSensitiveText,
  type RequestContextStore,
  type StructuredLogger,
} from '@secure-home/logging'

import {
  AuditModule,
  BufferedHouseholdAuditSink,
  DEFAULT_LOCAL_AUDIT_BUFFER_CAPACITY,
  HOUSEHOLD_AUDIT_TOKENS,
  HouseholdAuditEventFactory,
  InMemoryAuditBuffer,
  InMemoryAuditPort,
  InMemoryHouseholdAuditSink,
  type HouseholdAuditSink,
} from '../audit/index.js'
import {
  AuthorizationModule,
  createFailClosedHouseholdAuthorizationPort,
  FailClosedAuthorizationPort,
  OpenFgaReferenceAuthorizationAdapter,
  type AuthorizationAuditRecorder,
  type FgaRelationshipTuple,
  type HouseholdAuthorizationPort,
  type OpenFgaAvailabilityState,
} from '../authorization/index.js'
import {
  type ControlPlaneConfig,
  ControlPlaneConfigSchema,
  ConfigModule,
  parseControlPlaneConfig,
} from '../config/index.js'
import {
  ENERGY_API_TOKENS,
  SolarGenerationApiService,
  SolarGenerationController,
  SolarGenerationStateService,
  UnconfiguredEnergyTelemetryBoundary,
} from '../energy-api/index.js'
import { type SolarGenerationSubstrateReader } from '../gridwise/index.js'
import { HealthController, HealthService } from '../health/index.js'
import {
  GarageDoorStateService,
  HouseholdStateModule,
  TopologyBackedHouseholdStateBoundary,
  type GarageDoorSubstrateReader,
} from '../household-state/index.js'
import {
  type FastifyHookTarget,
  ProblemDetailsFilter,
  registerRequestContextHooks,
} from '../http/index.js'
import {
  IdentityModule,
  VerifiedIdentityBoundary,
  type IdentityBoundaryPort,
  type VerifiedIdentityBoundaryOptions,
} from '../identity/index.js'
import { LoggingModule, NestStructuredLogger } from '../logging/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { type HouseholdTopology, type HouseholdTopologyResolver } from '../topology/index.js'
import {
  GarageDoorApiService,
  type GarageApiAgentProvenanceResolver,
} from './garage-door-api.service.js'
import { GarageDoorController } from './garage-door.controller.js'
import {
  createGarageApiAuthorizationAuditRecorder,
  GARAGE_API_TOKENS,
  GarageApiAuditTraceRegistry,
} from './tokens.js'

export type GovernedAuthorizationOption =
  | {
      readonly kind: 'openfga_reference'
      readonly tuples?: readonly FgaRelationshipTuple[]
      readonly availability?: OpenFgaAvailabilityState
      readonly policyModelVersion?: string
      readonly permitValidityMs?: number
    }
  | {
      readonly kind: 'fail_closed'
      readonly policyModelVersion?: string
    }
  | {
      readonly kind: 'custom'
      readonly port:
        | HouseholdAuthorizationPort
        | ((auditRecorder: AuthorizationAuditRecorder) => HouseholdAuthorizationPort)
    }

export interface GovernedAuditOptions {
  readonly primarySink?: InMemoryHouseholdAuditSink
  readonly localBuffer?: InMemoryAuditBuffer
  readonly bufferCapacity?: number
  readonly dependencyName?: string
  readonly flushBatchSize?: number
  readonly sink?: HouseholdAuditSink
  readonly eventFactory?: HouseholdAuditEventFactory
}

export interface GovernedGarageApiOptions {
  readonly identity: IdentityBoundaryPort | VerifiedIdentityBoundaryOptions
  readonly topology: HouseholdTopology | HouseholdTopologyResolver
  readonly reader: GarageDoorSubstrateReader
  readonly solarReader?: SolarGenerationSubstrateReader
  readonly authorization: GovernedAuthorizationOption
  readonly audit?: GovernedAuditOptions
  readonly clock?: () => Date
  readonly logger?: StructuredLogger
  readonly agentProvenanceResolver?: GarageApiAgentProvenanceResolver
}

export interface GovernedGarageApiWiring {
  readonly dynamicModule: DynamicModule
  readonly identityBoundary: IdentityBoundaryPort
  readonly authorizationPort: HouseholdAuthorizationPort
  readonly openFgaAdapter?: OpenFgaReferenceAuthorizationAdapter
  readonly garageDoorStateService: GarageDoorStateService
  readonly solarGenerationStateService: SolarGenerationStateService
  readonly householdStateBoundary: TopologyBackedHouseholdStateBoundary
  readonly auditPort: InMemoryAuditPort
  readonly auditSink: HouseholdAuditSink
  readonly bufferedAuditSink?: BufferedHouseholdAuditSink
  readonly primaryAuditSink?: InMemoryHouseholdAuditSink
  readonly localAuditBuffer?: InMemoryAuditBuffer
  readonly auditEventFactory: HouseholdAuditEventFactory
  readonly traceRegistry: GarageApiAuditTraceRegistry
}

function isIdentityBoundaryPort(
  candidate: IdentityBoundaryPort | VerifiedIdentityBoundaryOptions,
): candidate is IdentityBoundaryPort {
  return (
    typeof (candidate as IdentityBoundaryPort).verifyCallerIdentity === 'function' &&
    typeof (candidate as IdentityBoundaryPort).boundaryStatus === 'function'
  )
}

/**
 * Resolves the governed module graph once so DI wiring and caller runtime
 * handles share the exact same instances (audit sink, trace registry, OpenFGA
 * adapter, topology-backed state service, and identity boundary).
 */
export function buildGovernedGarageApiWiring(
  options: GovernedGarageApiOptions,
): GovernedGarageApiWiring {
  const clock = options.clock ?? (() => new Date())
  const traceRegistry = new GarageApiAuditTraceRegistry()
  const auditEventFactory = options.audit?.eventFactory ?? new HouseholdAuditEventFactory({ clock })

  const auditPort = new InMemoryAuditPort()
  let primaryAuditSink: InMemoryHouseholdAuditSink | undefined
  let localAuditBuffer: InMemoryAuditBuffer | undefined
  let bufferedAuditSink: BufferedHouseholdAuditSink | undefined
  let auditSink: HouseholdAuditSink

  if (options.audit?.sink !== undefined) {
    auditSink = options.audit.sink
    primaryAuditSink = options.audit.primarySink
    localAuditBuffer = options.audit.localBuffer
  } else {
    primaryAuditSink =
      options.audit?.primarySink ??
      new InMemoryHouseholdAuditSink({
        ...(options.audit?.dependencyName !== undefined
          ? { dependencyName: options.audit.dependencyName }
          : {}),
      })
    localAuditBuffer =
      options.audit?.localBuffer ??
      new InMemoryAuditBuffer({
        maxCapacity: options.audit?.bufferCapacity ?? DEFAULT_LOCAL_AUDIT_BUFFER_CAPACITY,
        ...(options.audit?.dependencyName !== undefined
          ? { dependencyName: options.audit.dependencyName }
          : {}),
      })
    bufferedAuditSink = new BufferedHouseholdAuditSink({
      primary: primaryAuditSink,
      buffer: localAuditBuffer,
      ...(options.audit?.dependencyName !== undefined
        ? { dependencyName: options.audit.dependencyName }
        : {}),
      ...(options.audit?.flushBatchSize !== undefined
        ? { flushBatchSize: options.audit.flushBatchSize }
        : {}),
    })
    auditSink = bufferedAuditSink
  }

  const identityBoundary: IdentityBoundaryPort = isIdentityBoundaryPort(options.identity)
    ? options.identity
    : new VerifiedIdentityBoundary({
        verifier: options.identity.verifier,
        normalization: options.identity.normalization,
        ...(options.identity.logger !== undefined
          ? { logger: options.identity.logger }
          : options.logger !== undefined
            ? { logger: options.logger.child({ component: 'identity' }) }
            : {}),
      })

  const authorizationAuditRecorder = createGarageApiAuthorizationAuditRecorder(
    auditSink,
    traceRegistry,
    { auditEventFactory },
  )

  let openFgaAdapter: OpenFgaReferenceAuthorizationAdapter | undefined
  let authorizationPort: HouseholdAuthorizationPort
  if (options.authorization.kind === 'openfga_reference') {
    openFgaAdapter = new OpenFgaReferenceAuthorizationAdapter({
      auditRecorder: authorizationAuditRecorder,
      ...(options.authorization.tuples !== undefined
        ? { tuples: options.authorization.tuples }
        : {}),
      ...(options.authorization.availability !== undefined
        ? { availability: options.authorization.availability }
        : {}),
      ...(options.authorization.policyModelVersion !== undefined
        ? { policyModelVersion: options.authorization.policyModelVersion }
        : {}),
      ...(options.authorization.permitValidityMs !== undefined
        ? { permitValidityMs: options.authorization.permitValidityMs }
        : {}),
      clock,
    })
    authorizationPort = openFgaAdapter
  } else if (options.authorization.kind === 'fail_closed') {
    authorizationPort = createFailClosedHouseholdAuthorizationPort({
      auditRecorder: authorizationAuditRecorder,
      clock,
      ...(options.authorization.policyModelVersion !== undefined
        ? { policyModelVersion: options.authorization.policyModelVersion }
        : {}),
    })
  } else {
    authorizationPort =
      typeof options.authorization.port === 'function'
        ? options.authorization.port(authorizationAuditRecorder)
        : options.authorization.port
  }

  const garageDoorStateService = new GarageDoorStateService({
    topology: options.topology,
    reader: options.reader,
  })
  const solarReader: SolarGenerationSubstrateReader =
    options.solarReader ?? new UnconfiguredEnergyTelemetryBoundary(clock)
  const solarGenerationStateService = new SolarGenerationStateService({
    topology: options.topology,
    reader: solarReader,
  })
  const householdStateBoundary = new TopologyBackedHouseholdStateBoundary({
    topology: options.topology,
    reader: options.reader,
    now: clock,
  })

  const legacyAuthzPort = new FailClosedAuthorizationPort(auditPort)

  const dynamicModule: DynamicModule = {
    module: GarageApiModule,
    controllers: [GarageDoorController, SolarGenerationController],
    providers: [
      { provide: CONTROL_PLANE_TOKENS.auditPort, useValue: auditPort },
      ...(primaryAuditSink !== undefined
        ? [{ provide: HOUSEHOLD_AUDIT_TOKENS.primarySink, useValue: primaryAuditSink }]
        : []),
      ...(localAuditBuffer !== undefined
        ? [{ provide: HOUSEHOLD_AUDIT_TOKENS.localBuffer, useValue: localAuditBuffer }]
        : []),
      { provide: HOUSEHOLD_AUDIT_TOKENS.sink, useValue: auditSink },
      { provide: CONTROL_PLANE_TOKENS.identityBoundary, useValue: identityBoundary },
      { provide: CONTROL_PLANE_TOKENS.authorizationPort, useValue: legacyAuthzPort },
      { provide: CONTROL_PLANE_TOKENS.householdAuthorizationPort, useValue: authorizationPort },
      { provide: CONTROL_PLANE_TOKENS.householdStateBoundary, useValue: householdStateBoundary },
      { provide: GarageDoorStateService, useValue: garageDoorStateService },
      { provide: GARAGE_API_TOKENS.garageDoorStateService, useValue: garageDoorStateService },
      { provide: GARAGE_API_TOKENS.traceRegistry, useValue: traceRegistry },
      { provide: GARAGE_API_TOKENS.auditEventFactory, useValue: auditEventFactory },
      { provide: GARAGE_API_TOKENS.clock, useValue: clock },
      ...(options.agentProvenanceResolver !== undefined
        ? [
            {
              provide: GARAGE_API_TOKENS.agentProvenanceResolver,
              useValue: options.agentProvenanceResolver,
            },
          ]
        : []),
      { provide: SolarGenerationStateService, useValue: solarGenerationStateService },
      {
        provide: ENERGY_API_TOKENS.solarGenerationStateService,
        useValue: solarGenerationStateService,
      },
      { provide: ENERGY_API_TOKENS.energyTelemetryBoundary, useValue: solarReader },
      { provide: ENERGY_API_TOKENS.traceRegistry, useValue: traceRegistry },
      { provide: ENERGY_API_TOKENS.auditEventFactory, useValue: auditEventFactory },
      { provide: ENERGY_API_TOKENS.clock, useValue: clock },
      GarageDoorApiService,
      SolarGenerationApiService,
    ],
    exports: [
      CONTROL_PLANE_TOKENS.auditPort,
      HOUSEHOLD_AUDIT_TOKENS.sink,
      CONTROL_PLANE_TOKENS.identityBoundary,
      CONTROL_PLANE_TOKENS.authorizationPort,
      CONTROL_PLANE_TOKENS.householdAuthorizationPort,
      CONTROL_PLANE_TOKENS.householdStateBoundary,
      GarageDoorStateService,
      GarageDoorApiService,
      SolarGenerationStateService,
      SolarGenerationApiService,
    ],
  }

  return Object.freeze({
    dynamicModule,
    identityBoundary,
    authorizationPort,
    ...(openFgaAdapter !== undefined ? { openFgaAdapter } : {}),
    garageDoorStateService,
    solarGenerationStateService,
    householdStateBoundary,
    auditPort,
    auditSink,
    ...(bufferedAuditSink !== undefined ? { bufferedAuditSink } : {}),
    ...(primaryAuditSink !== undefined ? { primaryAuditSink } : {}),
    ...(localAuditBuffer !== undefined ? { localAuditBuffer } : {}),
    auditEventFactory,
    traceRegistry,
  })
}

/**
 * Default fail-closed `GarageApiModule` mounted in `ControlPlaneModule`.
 * Uses `UnconfiguredIdentityBoundary`, `FailClosedHouseholdAuthorizationPort`,
 * and `AuditModule` with ZERO live topology or Home Assistant wiring.
 */
@Module({
  imports: [AuditModule, AuthorizationModule, IdentityModule, HouseholdStateModule],
  controllers: [GarageDoorController],
  providers: [
    {
      provide: GARAGE_API_TOKENS.traceRegistry,
      useFactory: (): GarageApiAuditTraceRegistry => new GarageApiAuditTraceRegistry(),
    },
    {
      provide: GARAGE_API_TOKENS.auditEventFactory,
      useFactory: (): HouseholdAuditEventFactory => new HouseholdAuditEventFactory(),
    },
    GarageDoorApiService,
  ],
  exports: [GarageDoorApiService],
})
export class GarageApiModule {
  public static forGoverned(options: GovernedGarageApiOptions): DynamicModule {
    return buildGovernedGarageApiWiring(options).dynamicModule
  }
}

@Module({})
class GovernedControlPlaneModule {
  public static register(options: {
    readonly config: ControlPlaneConfig
    readonly logger: StructuredLogger
    readonly contextStore: RequestContextStore
    readonly garageApiModule: DynamicModule
  }): DynamicModule {
    return {
      module: GovernedControlPlaneModule,
      imports: [
        ConfigModule.forRoot(options.config),
        LoggingModule.forRoot({
          logger: options.logger,
          contextStore: options.contextStore,
        }),
        options.garageApiModule,
      ],
      controllers: [HealthController],
      providers: [
        HealthService,
        {
          provide: CONTROL_PLANE_TOKENS.healthService,
          useExisting: HealthService,
        },
      ],
    }
  }
}

export interface CreateGovernedControlPlaneOptions extends GovernedGarageApiOptions {
  readonly config?: ControlPlaneConfig
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly logDestination?: Writable
  readonly silentLogs?: boolean
}

export interface GovernedControlPlaneRuntime {
  readonly app: NestFastifyApplication
  readonly config: ControlPlaneConfig
  readonly logger: StructuredLogger
  readonly contextStore: RequestContextStore
  readonly healthService: HealthService
  readonly identityBoundary: IdentityBoundaryPort
  readonly authorizationPort: HouseholdAuthorizationPort
  readonly openFgaAdapter?: OpenFgaReferenceAuthorizationAdapter
  readonly garageDoorStateService: GarageDoorStateService
  readonly solarGenerationStateService: SolarGenerationStateService
  readonly householdStateBoundary: TopologyBackedHouseholdStateBoundary
  readonly auditSink: HouseholdAuditSink
  readonly bufferedAuditSink?: BufferedHouseholdAuditSink
  readonly primaryAuditSink?: InMemoryHouseholdAuditSink
  readonly localAuditBuffer?: InMemoryAuditBuffer
  readonly auditEventFactory: HouseholdAuditEventFactory
}

export interface RunningGovernedControlPlane extends GovernedControlPlaneRuntime {
  readonly address: string
  readonly port: number
  readonly url: string
  close(reason?: string): Promise<void>
}

/**
 * Opt-in NestJS/Fastify governed control-plane composition factory wiring
 * caller authentication (#32), relationship authorization (#33), canonical
 * household topology (#30), read-only garage-door state normalization (#29/#31),
 * and typed outage-buffered audit (#34) onto `GET /v1/garage/doors/{doorId}/state`.
 */
export async function createGovernedControlPlaneApp(
  options: CreateGovernedControlPlaneOptions,
): Promise<GovernedControlPlaneRuntime> {
  const config =
    options.config !== undefined
      ? ControlPlaneConfigSchema.parse(options.config)
      : parseControlPlaneConfig({
          CONTROL_PLANE_HOST: '127.0.0.1',
          CONTROL_PLANE_PORT: '0',
          CONTROL_PLANE_ENV: 'test',
          ...(options.env ?? {}),
        })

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

  const wiring = buildGovernedGarageApiWiring({
    identity: options.identity,
    topology: options.topology,
    reader: options.reader,
    ...(options.solarReader !== undefined ? { solarReader: options.solarReader } : {}),
    authorization: options.authorization,
    ...(options.audit !== undefined ? { audit: options.audit } : {}),
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
    ...(options.agentProvenanceResolver !== undefined
      ? { agentProvenanceResolver: options.agentProvenanceResolver }
      : {}),
    logger,
  })

  const adapter = new FastifyAdapter({ logger: false, exposeHeadRoutes: false })
  const nestLogger = new NestStructuredLogger(logger.child({ component: 'nestjs' }))

  let app: NestFastifyApplication
  try {
    app = await NestFactory.create<NestFastifyApplication>(
      GovernedControlPlaneModule.register({
        config,
        logger,
        contextStore,
        garageApiModule: wiring.dynamicModule,
      }),
      adapter,
      {
        logger: nestLogger,
        abortOnError: false,
      },
    )
  } catch (error) {
    logger.error('control_plane.governed_bootstrap.failed', {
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
    identityBoundary: wiring.identityBoundary,
    authorizationPort: wiring.authorizationPort,
    ...(wiring.openFgaAdapter !== undefined ? { openFgaAdapter: wiring.openFgaAdapter } : {}),
    garageDoorStateService: wiring.garageDoorStateService,
    solarGenerationStateService: wiring.solarGenerationStateService,
    householdStateBoundary: wiring.householdStateBoundary,
    auditSink: wiring.auditSink,
    ...(wiring.bufferedAuditSink !== undefined
      ? { bufferedAuditSink: wiring.bufferedAuditSink }
      : {}),
    ...(wiring.primaryAuditSink !== undefined ? { primaryAuditSink: wiring.primaryAuditSink } : {}),
    ...(wiring.localAuditBuffer !== undefined ? { localAuditBuffer: wiring.localAuditBuffer } : {}),
    auditEventFactory: wiring.auditEventFactory,
  }
}

/**
 * Starts the governed control-plane HTTP server on loopback (`127.0.0.1:0` by
 * default) for real HTTP (`fetch`) integration tests and offline demos.
 */
export async function startGovernedControlPlane(
  options: CreateGovernedControlPlaneOptions,
): Promise<RunningGovernedControlPlane> {
  const runtime = await createGovernedControlPlaneApp(options)
  const { app, config, logger, healthService } = runtime

  try {
    await app.listen(config.port, config.host)
  } catch (error) {
    healthService.setLifecycleState('stopped')
    logger.error('control_plane.governed_start.failed', {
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

  let closePromise: Promise<void> | undefined
  const close = (reason = 'requested'): Promise<void> => {
    if (closePromise !== undefined) {
      return closePromise
    }
    closePromise = (async () => {
      healthService.setLifecycleState('draining')
      try {
        await app.close()
      } finally {
        healthService.setLifecycleState('stopped')
        logger.info('control_plane.governed_shutdown.completed', { reason })
        await logger.close()
      }
    })()
    return closePromise
  }

  return {
    ...runtime,
    address: boundHost,
    port: boundPort,
    url,
    close,
  }
}
