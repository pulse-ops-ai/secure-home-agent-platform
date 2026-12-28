/**
 * Governed read-only HTTP controller exposing EXACTLY ONE energy endpoint:
 * `GET /v1/energy/solar/{meterId}/state` (`GetSolarGeneration`).
 *
 * Intentionally exposes ZERO battery control routes, ZERO preference mutation
 * routes, ZERO household load routes, and ZERO circuit history routes.
 */
import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common'
import { type SolarGenerationStateResourceResponseT } from '@secure-home/contracts'
import { type RequestContextStore } from '@secure-home/logging'

import { buildHeaderMapFromRawHeaders, type HeaderMap } from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { SolarGenerationApiService } from './solar-generation-api.service.js'

interface FastifySolarRequestLike {
  readonly url?: string
  readonly ip?: string
  readonly query?: unknown
  readonly body?: unknown
  readonly headers?: HeaderMap
  readonly raw?: {
    readonly url?: string
    readonly rawHeaders?: readonly string[]
  }
}

interface FastifySolarReplyLike {
  header(name: string, value: string): unknown
}

@Controller('v1/energy/solar')
export class SolarGenerationController {
  readonly #solarGenerationApiService: SolarGenerationApiService
  readonly #contextStore: RequestContextStore

  public constructor(
    @Inject(SolarGenerationApiService) solarGenerationApiService: SolarGenerationApiService,
    @Inject(CONTROL_PLANE_TOKENS.contextStore) contextStore: RequestContextStore,
  ) {
    this.#solarGenerationApiService = solarGenerationApiService
    this.#contextStore = contextStore
  }

  @Get(':meterId/state')
  public async getSolarGeneration(
    @Param('meterId') rawMeterId: string,
    @Req() request: FastifySolarRequestLike,
    @Res({ passthrough: true }) reply: FastifySolarReplyLike,
  ): Promise<SolarGenerationStateResourceResponseT> {
    const rawHeaders = request.raw?.rawHeaders
    const effectiveHeaders: HeaderMap =
      Array.isArray(rawHeaders) && rawHeaders.length > 0
        ? buildHeaderMapFromRawHeaders(rawHeaders)
        : (request.headers ?? {})

    const rawUrl = request.raw?.url ?? request.url ?? '/'
    const requestContext = this.#contextStore.get()

    const result = await this.#solarGenerationApiService.handleGetSolarGeneration({
      rawMeterId,
      rawUrl,
      query: request.query,
      ...(request.body !== undefined ? { body: request.body } : {}),
      headers: effectiveHeaders,
      ...(request.ip !== undefined ? { remoteAddress: request.ip } : {}),
      ...(requestContext !== undefined ? { requestContext } : {}),
    })

    reply.header('x-request-id', result.requestId)
    reply.header('x-correlation-id', result.correlationId)
    return result.body
  }
}
