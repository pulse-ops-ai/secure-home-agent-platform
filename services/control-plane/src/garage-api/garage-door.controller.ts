/**
 * Governed read-only HTTP controller exposing EXACTLY ONE product endpoint:
 * `GET /v1/garage/doors/{doorId}/state` (GitHub Issue #35, `GetGarageDoorState`).
 *
 * Intentionally exposes ZERO convenience alias routes and ZERO actuation routes.
 */
import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common'
import { type GarageDoorStateResourceResponseT } from '@secure-home/contracts'
import { type RequestContextStore } from '@secure-home/logging'

import { buildHeaderMapFromRawHeaders, type HeaderMap } from '../identity/index.js'
import { CONTROL_PLANE_TOKENS } from '../tokens.js'
import { GarageDoorApiService } from './garage-door-api.service.js'

interface FastifyGarageRequestLike {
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

interface FastifyGarageReplyLike {
  header(name: string, value: string): unknown
}

@Controller('v1/garage/doors')
export class GarageDoorController {
  readonly #garageDoorApiService: GarageDoorApiService
  readonly #contextStore: RequestContextStore

  public constructor(
    @Inject(GarageDoorApiService) garageDoorApiService: GarageDoorApiService,
    @Inject(CONTROL_PLANE_TOKENS.contextStore) contextStore: RequestContextStore,
  ) {
    this.#garageDoorApiService = garageDoorApiService
    this.#contextStore = contextStore
  }

  @Get(':doorId/state')
  public async getGarageDoorState(
    @Param('doorId') rawDoorId: string,
    @Req() request: FastifyGarageRequestLike,
    @Res({ passthrough: true }) reply: FastifyGarageReplyLike,
  ): Promise<GarageDoorStateResourceResponseT> {
    const rawHeaders = request.raw?.rawHeaders
    const effectiveHeaders: HeaderMap =
      Array.isArray(rawHeaders) && rawHeaders.length > 0
        ? buildHeaderMapFromRawHeaders(rawHeaders)
        : (request.headers ?? {})

    const rawUrl = request.raw?.url ?? request.url ?? '/'
    const requestContext = this.#contextStore.get()

    const result = await this.#garageDoorApiService.handleGetGarageDoorState({
      rawDoorId,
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
