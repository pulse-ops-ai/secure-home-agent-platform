/**
 * Disposable loopback HTTP OpenFGA server fixture (`127.0.0.1:0`) implementing
 * `POST /stores/{storeId}/check` backed by `OpenFgaReferenceAuthorizationAdapter`
 * and canonical `household-model.fga` (`1.0.0`) for offline Stage B testing.
 *
 * Supports deterministic fault injection (`unavailable`, `timeout`,
 * `model_mismatch`, `malformed_json`), optional constant-time Bearer client
 * token verification, and check-request recording with zero secret logging.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { type Socket } from 'node:net'

import { InMemoryAuthorizationAuditRecorder } from './household-authorization.port.js'
import {
  type FgaConditionValue,
  type FgaRelationshipTuple,
  OpenFgaReferenceAuthorizationAdapter,
} from './reference-adapter.js'

const MAX_REQUEST_BODY_BYTES = 32_768
const DEFAULT_TIMEOUT_FAULT_DELAY_MS = 5_000
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

export type FakeOpenFgaFaultMode =
  'healthy' | 'unavailable' | 'timeout' | 'model_mismatch' | 'malformed_json'

export interface FakeOpenFgaRecordedCheck {
  readonly storeId: string
  readonly authorizationModelId?: string
  readonly tupleKey?: {
    readonly user: string
    readonly relation: string
    readonly object: string
  }
  readonly context?: Readonly<Record<string, FgaConditionValue>>
  readonly httpStatus: number
  readonly allowed?: boolean
  readonly faultMode: FakeOpenFgaFaultMode
}

export interface FakeOpenFgaHttpServerOptions {
  readonly storeId?: string
  readonly authorizationModelId?: string
  readonly tuples?: readonly FgaRelationshipTuple[]
  readonly faultMode?: FakeOpenFgaFaultMode
  readonly timeoutFaultDelayMs?: number
  readonly requiredClientCredential?: string
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(sha256Digest(a), sha256Digest(b))
}

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKey(item, depth + 1))
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return true
    }
    if (hasForbiddenKey((value as Record<string, unknown>)[key], depth + 1)) {
      return true
    }
  }
  return false
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): void {
  if (res.writableEnded || res.destroyed) {
    return
  }
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json')
  if (extraHeaders !== undefined) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v)
    }
  }
  res.end(JSON.stringify(body))
}

function extractContextMap(raw: unknown): Readonly<Record<string, FgaConditionValue>> | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  const out: Record<string, FgaConditionValue> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v
    }
  }
  return Object.freeze(out)
}

/**
 * Self-contained loopback OpenFGA HTTP server backed by canonical
 * `OpenFgaReferenceAuthorizationAdapter` (`household-model.fga` v1.0.0).
 */
export class FakeOpenFgaHttpServer {
  public readonly storeId: string
  public readonly authorizationModelId: string

  readonly #referenceAdapter: OpenFgaReferenceAuthorizationAdapter
  readonly #recordedChecks: FakeOpenFgaRecordedCheck[] = []
  readonly #activeSockets = new Set<Socket>()
  readonly #pendingTimers = new Set<ReturnType<typeof setTimeout>>()
  readonly #timeoutFaultDelayMs: number

  #requiredClientCredential: string | undefined
  #faultMode: FakeOpenFgaFaultMode
  #server: Server | undefined
  #baseUrl: string | undefined
  #port: number | undefined

  public constructor(options: FakeOpenFgaHttpServerOptions = {}) {
    this.storeId = options.storeId ?? 'store-household-offline-001'
    this.authorizationModelId = options.authorizationModelId ?? 'model-household-1-0-0'
    this.#faultMode = options.faultMode ?? 'healthy'
    this.#timeoutFaultDelayMs = options.timeoutFaultDelayMs ?? DEFAULT_TIMEOUT_FAULT_DELAY_MS
    this.#requiredClientCredential = options.requiredClientCredential
    this.#referenceAdapter = new OpenFgaReferenceAuthorizationAdapter({
      auditRecorder: new InMemoryAuthorizationAuditRecorder(),
      ...(options.tuples !== undefined ? { tuples: options.tuples } : {}),
    })
  }

  public get baseUrl(): string {
    if (this.#baseUrl === undefined) {
      throw new Error('FakeOpenFgaHttpServer is not started')
    }
    return this.#baseUrl
  }

  public get port(): number {
    if (this.#port === undefined) {
      throw new Error('FakeOpenFgaHttpServer is not started')
    }
    return this.#port
  }

  public setFaultMode(mode: FakeOpenFgaFaultMode): void {
    this.#faultMode = mode
  }

  public getFaultMode(): FakeOpenFgaFaultMode {
    return this.#faultMode
  }

  public setRequiredClientCredential(credential: string | undefined): void {
    this.#requiredClientCredential = credential
  }

  public addTuple(tuple: FgaRelationshipTuple): void {
    this.#referenceAdapter.addTuple(tuple)
  }

  public removeTuple(tuple: FgaRelationshipTuple): boolean {
    return this.#referenceAdapter.removeTuple(tuple)
  }

  public getRecordedChecks(): readonly FakeOpenFgaRecordedCheck[] {
    return Object.freeze([...this.#recordedChecks])
  }

  public resetRecordedChecks(): void {
    this.#recordedChecks.length = 0
  }

  public async start(): Promise<{ readonly baseUrl: string; readonly port: number }> {
    if (this.#server !== undefined && this.#baseUrl !== undefined && this.#port !== undefined) {
      return { baseUrl: this.#baseUrl, port: this.#port }
    }

    const server = createServer((req, res) => {
      this.#handleRequest(req, res)
    })

    server.on('connection', (socket) => {
      this.#activeSockets.add(socket)
      socket.on('close', () => {
        this.#activeSockets.delete(socket)
      })
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })

    const address = server.address()
    if (address === null || typeof address === 'string') {
      throw new Error('FakeOpenFgaHttpServer failed to resolve ephemeral TCP port')
    }

    this.#server = server
    this.#port = address.port
    this.#baseUrl = `http://127.0.0.1:${String(address.port)}`
    return { baseUrl: this.#baseUrl, port: this.#port }
  }

  public async stop(): Promise<void> {
    for (const timer of this.#pendingTimers) {
      clearTimeout(timer)
    }
    this.#pendingTimers.clear()

    for (const socket of Array.from(this.#activeSockets)) {
      socket.destroy()
    }
    this.#activeSockets.clear()

    const server = this.#server
    this.#server = undefined
    this.#baseUrl = undefined
    this.#port = undefined

    if (server === undefined) {
      return
    }

    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve()
      })
    })
  }

  #handleRequest(req: IncomingMessage, res: ServerResponse): void {
    req.on('error', () => {
      if (!res.writableEnded && !res.destroyed) {
        res.destroy()
      }
    })
    res.on('error', () => undefined)

    const expectedPath = `/stores/${encodeURIComponent(this.storeId)}/check`
    const requestPath = (req.url ?? '').split('?')[0] ?? ''

    if (req.method !== 'POST' || requestPath !== expectedPath) {
      res.statusCode = 404
      res.setHeader('content-type', 'application/json')
      res.setHeader('connection', 'close')
      res.end(JSON.stringify({ code: 'not_found', message: 'Route not found' }))
      return
    }

    if (this.#requiredClientCredential !== undefined) {
      const authHeader = req.headers.authorization ?? ''
      const prefix = 'Bearer '
      const provided = authHeader.startsWith(prefix) ? authHeader.slice(prefix.length) : ''
      if (provided.length === 0 || !constantTimeEquals(provided, this.#requiredClientCredential)) {
        this.#recordedChecks.push(
          Object.freeze({
            storeId: this.storeId,
            httpStatus: 401,
            faultMode: this.#faultMode,
          }),
        )
        sendJson(res, 401, { code: 'unauthenticated', message: 'Invalid client bearer credential' })
        return
      }
    }

    const chunks: Buffer[] = []
    let receivedBytes = 0
    let oversized = false

    req.on('data', (chunk: Buffer) => {
      if (oversized) {
        return
      }
      receivedBytes += chunk.length
      if (receivedBytes > MAX_REQUEST_BODY_BYTES) {
        oversized = true
        req.pause()
        res.statusCode = 413
        res.setHeader('content-type', 'application/json')
        res.setHeader('connection', 'close')
        res.end(
          JSON.stringify({
            code: 'payload_too_large',
            message: 'Request body exceeded size limit',
          }),
          () => {
            if (!req.destroyed) {
              req.destroy()
            }
          },
        )
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      if (oversized) {
        return
      }
      this.#dispatchCheck(Buffer.concat(chunks).toString('utf8'), req, res)
    })
  }

  #dispatchCheck(rawBody: string, req: IncomingMessage, res: ServerResponse): void {
    const currentFaultMode = this.#faultMode

    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      this.#recordedChecks.push(
        Object.freeze({ storeId: this.storeId, httpStatus: 400, faultMode: currentFaultMode }),
      )
      sendJson(res, 400, { code: 'validation_error', message: 'Invalid JSON request body' })
      return
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      hasForbiddenKey(parsed)
    ) {
      this.#recordedChecks.push(
        Object.freeze({ storeId: this.storeId, httpStatus: 400, faultMode: currentFaultMode }),
      )
      sendJson(res, 400, { code: 'validation_error', message: 'Malformed check payload' })
      return
    }

    const record = parsed as Record<string, unknown>
    const modelId =
      typeof record['authorization_model_id'] === 'string'
        ? record['authorization_model_id']
        : undefined
    const rawTuple = record['tuple_key']
    const tupleRecord =
      typeof rawTuple === 'object' && rawTuple !== null && !Array.isArray(rawTuple)
        ? (rawTuple as Record<string, unknown>)
        : undefined
    const user = typeof tupleRecord?.['user'] === 'string' ? tupleRecord['user'] : undefined
    const relation =
      typeof tupleRecord?.['relation'] === 'string' ? tupleRecord['relation'] : undefined
    const object = typeof tupleRecord?.['object'] === 'string' ? tupleRecord['object'] : undefined
    const context = extractContextMap(record['context'])

    if (user === undefined || relation === undefined || object === undefined) {
      this.#recordedChecks.push(
        Object.freeze({
          storeId: this.storeId,
          ...(modelId !== undefined ? { authorizationModelId: modelId } : {}),
          httpStatus: 400,
          faultMode: currentFaultMode,
        }),
      )
      sendJson(res, 400, { code: 'validation_error', message: 'tuple_key is required' })
      return
    }

    const tupleKey = Object.freeze({ user, relation, object })

    if (currentFaultMode === 'timeout') {
      this.#recordedChecks.push(
        Object.freeze({
          storeId: this.storeId,
          ...(modelId !== undefined ? { authorizationModelId: modelId } : {}),
          tupleKey,
          ...(context !== undefined ? { context } : {}),
          httpStatus: 504,
          faultMode: currentFaultMode,
        }),
      )
      const timer = setTimeout(() => {
        this.#pendingTimers.delete(timer)
        sendJson(res, 504, { code: 'timeout', message: 'Synthetic OpenFGA timeout' })
      }, this.#timeoutFaultDelayMs)
      this.#pendingTimers.add(timer)
      req.once('close', () => {
        if (this.#pendingTimers.has(timer)) {
          clearTimeout(timer)
          this.#pendingTimers.delete(timer)
        }
      })
      return
    }

    if (currentFaultMode === 'unavailable') {
      this.#recordedChecks.push(
        Object.freeze({
          storeId: this.storeId,
          ...(modelId !== undefined ? { authorizationModelId: modelId } : {}),
          tupleKey,
          ...(context !== undefined ? { context } : {}),
          httpStatus: 503,
          faultMode: currentFaultMode,
        }),
      )
      sendJson(res, 503, { code: 'service_unavailable', message: 'OpenFGA store unavailable' })
      return
    }

    if (currentFaultMode === 'malformed_json') {
      this.#recordedChecks.push(
        Object.freeze({
          storeId: this.storeId,
          ...(modelId !== undefined ? { authorizationModelId: modelId } : {}),
          tupleKey,
          ...(context !== undefined ? { context } : {}),
          httpStatus: 200,
          faultMode: currentFaultMode,
        }),
      )
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end('{"allowed":')
      return
    }

    if (currentFaultMode === 'model_mismatch' || modelId !== this.authorizationModelId) {
      this.#recordedChecks.push(
        Object.freeze({
          storeId: this.storeId,
          ...(modelId !== undefined ? { authorizationModelId: modelId } : {}),
          tupleKey,
          ...(context !== undefined ? { context } : {}),
          httpStatus: 400,
          faultMode: currentFaultMode,
        }),
      )
      sendJson(res, 400, {
        code: 'authorization_model_not_found',
        message: 'Pinned authorization model ID does not match active model',
      })
      return
    }

    const allowed = this.#referenceAdapter.checkRelation(user, relation, object, context ?? {})
    this.#recordedChecks.push(
      Object.freeze({
        storeId: this.storeId,
        authorizationModelId: this.authorizationModelId,
        tupleKey,
        ...(context !== undefined ? { context } : {}),
        httpStatus: 200,
        allowed,
        faultMode: currentFaultMode,
      }),
    )
    sendJson(
      res,
      200,
      { allowed, resolution: '' },
      { 'x-openfga-authorization-model-id': this.authorizationModelId },
    )
  }
}
