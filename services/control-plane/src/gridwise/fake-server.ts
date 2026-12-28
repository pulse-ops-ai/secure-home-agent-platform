/**
 * Loopback-only synthetic Gridwise HTTP server (`127.0.0.1:0`) for offline
 * unit, integration, and interactive CLI tests.
 *
 * Security & testing guarantees:
 * - Binds strictly to `127.0.0.1` on an ephemeral port (`0`).
 * - Enforces Bearer authentication on every request.
 * - Accepts ONLY `GET /status/current`, rejecting any other HTTP method (`405`)
 *   or path (`404`), and recording every incoming request method & path.
 * - Includes synthetic unrelated energy fields (`home_w`, `battery_w`,
 *   `grid_w`, `soc_pct`, `reserve_pct`, `mode`, `grid_export`) in healthy
 *   responses specifically so tests can prove `ReadOnlyGridwiseClient` strips
 *   and discards them completely.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

const ALLOWED_PATH = '/status/current' as const

export type FakeGridwiseMode =
  | { readonly kind: 'generating'; readonly solarW?: number; readonly timestampIso?: string }
  | { readonly kind: 'zero'; readonly timestampIso?: string }
  | { readonly kind: 'standby'; readonly solarW?: number; readonly timestampIso?: string }
  | {
      readonly kind: 'negative_implausible'
      readonly solarW?: number
      readonly timestampIso?: string
    }
  | { readonly kind: 'missing_solar'; readonly timestampIso?: string }
  | { readonly kind: 'null_solar'; readonly timestampIso?: string }
  | { readonly kind: 'non_numeric_solar'; readonly timestampIso?: string }
  | { readonly kind: 'stale'; readonly solarW?: number; readonly ageSeconds?: number }
  | { readonly kind: 'future_skew'; readonly solarW?: number; readonly skewSeconds?: number }
  | { readonly kind: 'invalid_timestamp'; readonly solarW?: number }
  | { readonly kind: 'http_500' }
  | { readonly kind: 'http_503' }
  | { readonly kind: 'http_401' }
  | { readonly kind: 'http_403' }
  | { readonly kind: 'timeout'; readonly delayMs?: number }
  | { readonly kind: 'malformed_json' }
  | { readonly kind: 'non_object_json' }
  | {
      readonly kind: 'proto_pollution_json'
      readonly solarW?: number
      readonly timestampIso?: string
    }
  | { readonly kind: 'oversized_body'; readonly byteSize?: number }

export interface FakeGridwiseRecordedRequest {
  readonly method: string
  readonly path: string
  readonly authorized: boolean
  readonly statusCode: number
}

export interface FakeGridwiseServerOptions {
  readonly acceptedTokens: readonly string[]
  readonly initialMode?: FakeGridwiseMode
  readonly now?: () => Date
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

function buildSyntheticPayloadWithUnrelatedFields(
  timestamp: string,
  solarEntry: { readonly include: boolean; readonly value?: unknown },
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    timestamp,
    // Deliberately included synthetic unrelated fields to prove strict field
    // minimization strips them completely before normalized state or logs.
    home_w: 1840,
    battery_w: -920,
    grid_w: -1490,
    soc_pct: 82,
    reserve_pct: 20,
    mode: 'self_powered',
    grid_export: true,
  }
  if (solarEntry.include) {
    payload['solar_w'] = solarEntry.value
  }
  return payload
}

export class FakeGridwiseServer {
  readonly #acceptedDigests: readonly Buffer[]
  readonly #now: () => Date
  readonly #recordedRequests: FakeGridwiseRecordedRequest[] = []
  readonly #activeTimers = new Set<ReturnType<typeof setTimeout>>()

  #mode: FakeGridwiseMode
  #server: Server | undefined
  #baseUrl: string | undefined

  public constructor(options: FakeGridwiseServerOptions) {
    this.#acceptedDigests = Object.freeze(options.acceptedTokens.map(sha256Digest))
    this.#now = options.now ?? (() => new Date())
    this.#mode = options.initialMode ?? { kind: 'generating', solarW: 4250 }
  }

  public get baseUrl(): string {
    if (this.#baseUrl === undefined) {
      throw new Error('FakeGridwiseServer has not been started')
    }
    return this.#baseUrl
  }

  public setMode(mode: FakeGridwiseMode): void {
    this.#mode = mode
  }

  public getMode(): FakeGridwiseMode {
    return this.#mode
  }

  public getRequestCount(): number {
    return this.#recordedRequests.length
  }

  public getRecordedRequests(): readonly FakeGridwiseRecordedRequest[] {
    return Object.freeze([...this.#recordedRequests])
  }

  public hasOnlyAllowedReadOnlyRequests(): boolean {
    return this.#recordedRequests.every((req) => req.method === 'GET' && req.path === ALLOWED_PATH)
  }

  public resetRequests(): void {
    this.#recordedRequests.length = 0
  }

  public async start(): Promise<{ readonly baseUrl: string; readonly port: number }> {
    if (this.#server !== undefined) {
      const address = this.#server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      return { baseUrl: this.baseUrl, port }
    }

    const server = createServer((req, res) => {
      this.#handleRequest(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })

    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    this.#server = server
    this.#baseUrl = `http://127.0.0.1:${String(port)}`
    return { baseUrl: this.#baseUrl, port }
  }

  public async stop(): Promise<void> {
    for (const timer of this.#activeTimers) {
      clearTimeout(timer)
    }
    this.#activeTimers.clear()

    const server = this.#server
    this.#server = undefined
    this.#baseUrl = undefined
    if (server === undefined) {
      return
    }
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections()
    }
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve()
      })
    })
  }

  #isAuthorized(req: IncomingMessage): boolean {
    const rawHeader = req.headers['authorization']
    if (typeof rawHeader !== 'string' || !rawHeader.startsWith('Bearer ')) {
      return false
    }
    const candidate = rawHeader.slice('Bearer '.length)
    if (candidate.length === 0) {
      return false
    }
    const candidateDigest = sha256Digest(candidate)
    return this.#acceptedDigests.some((expected) => timingSafeEqual(expected, candidateDigest))
  }

  #record(method: string, path: string, authorized: boolean, statusCode: number): void {
    this.#recordedRequests.push(
      Object.freeze({
        method,
        path,
        authorized,
        statusCode,
      }),
    )
  }

  #sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
    const serialized = JSON.stringify(body)
    res.writeHead(statusCode, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(serialized, 'utf8'),
    })
    res.end(serialized)
  }

  #sendRaw(res: ServerResponse, statusCode: number, rawBody: string): void {
    res.writeHead(statusCode, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(rawBody, 'utf8'),
    })
    res.end(rawBody)
  }

  #handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const method = (req.method ?? 'UNKNOWN').toUpperCase()
    let pathname = '/'
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    } catch {
      pathname = req.url ?? '/'
    }

    const authorized = this.#isAuthorized(req)

    if (method !== 'GET') {
      this.#record(method, pathname, authorized, 405)
      this.#sendJson(res, 405, { error: 'MethodNotAllowed' })
      return
    }

    if (pathname !== ALLOWED_PATH) {
      this.#record(method, pathname, authorized, 404)
      this.#sendJson(res, 404, { error: 'NotFound' })
      return
    }

    if (!authorized) {
      this.#record(method, pathname, false, 401)
      this.#sendJson(res, 401, { error: 'Unauthorized' })
      return
    }

    const mode = this.#mode
    const nowMs = this.#now().getTime()
    const freshTs = new Date(nowMs - 2_000).toISOString()

    switch (mode.kind) {
      case 'generating': {
        const ts = mode.timestampIso ?? freshTs
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(ts, {
            include: true,
            value: mode.solarW ?? 4250,
          }),
        )
        return
      }

      case 'zero': {
        const ts = mode.timestampIso ?? freshTs
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(ts, { include: true, value: 0 }),
        )
        return
      }

      case 'standby': {
        const ts = mode.timestampIso ?? freshTs
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(ts, {
            include: true,
            value: mode.solarW ?? -12,
          }),
        )
        return
      }

      case 'negative_implausible': {
        const ts = mode.timestampIso ?? freshTs
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(ts, {
            include: true,
            value: mode.solarW ?? -250,
          }),
        )
        return
      }

      case 'missing_solar': {
        const ts = mode.timestampIso ?? freshTs
        this.#record(method, pathname, true, 200)
        this.#sendJson(res, 200, buildSyntheticPayloadWithUnrelatedFields(ts, { include: false }))
        return
      }

      case 'null_solar': {
        const ts = mode.timestampIso ?? freshTs
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(ts, { include: true, value: null }),
        )
        return
      }

      case 'non_numeric_solar': {
        const ts = mode.timestampIso ?? freshTs
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(ts, { include: true, value: 'NaN' }),
        )
        return
      }

      case 'stale': {
        const ageSeconds = mode.ageSeconds ?? 900
        const staleTs = new Date(nowMs - ageSeconds * 1_000).toISOString()
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(staleTs, {
            include: true,
            value: mode.solarW ?? 3100,
          }),
        )
        return
      }

      case 'future_skew': {
        const skewSeconds = mode.skewSeconds ?? 30
        const futureTs = new Date(nowMs + skewSeconds * 1_000).toISOString()
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields(futureTs, {
            include: true,
            value: mode.solarW ?? 3100,
          }),
        )
        return
      }

      case 'invalid_timestamp': {
        this.#record(method, pathname, true, 200)
        this.#sendJson(
          res,
          200,
          buildSyntheticPayloadWithUnrelatedFields('not-a-timestamp', {
            include: true,
            value: mode.solarW ?? 2500,
          }),
        )
        return
      }

      case 'http_500':
        this.#record(method, pathname, true, 500)
        this.#sendJson(res, 500, {
          error: 'TelemetryUnavailable',
          detail: 'Energy telemetry bus unavailable.',
        })
        return

      case 'http_503':
        this.#record(method, pathname, true, 503)
        this.#sendJson(res, 503, { error: 'ServiceUnavailable' })
        return

      case 'http_401':
        this.#record(method, pathname, true, 401)
        this.#sendJson(res, 401, { error: 'Unauthorized' })
        return

      case 'http_403':
        this.#record(method, pathname, true, 403)
        this.#sendJson(res, 403, { error: 'Forbidden' })
        return

      case 'timeout': {
        this.#record(method, pathname, true, 504)
        const delayMs = mode.delayMs ?? 5_000
        const timer = setTimeout(() => {
          this.#activeTimers.delete(timer)
          if (!res.writableEnded) {
            this.#sendJson(
              res,
              200,
              buildSyntheticPayloadWithUnrelatedFields(freshTs, { include: true, value: 4250 }),
            )
          }
        }, delayMs)
        timer.unref()
        this.#activeTimers.add(timer)
        req.once('close', () => {
          clearTimeout(timer)
          this.#activeTimers.delete(timer)
        })
        return
      }

      case 'malformed_json':
        this.#record(method, pathname, true, 200)
        this.#sendRaw(res, 200, '{"timestamp":"2026-08-06T12:00:00Z","solar_w":4250')
        return

      case 'non_object_json':
        this.#record(method, pathname, true, 200)
        this.#sendRaw(res, 200, '[4250]')
        return

      case 'proto_pollution_json': {
        const ts = mode.timestampIso ?? freshTs
        const solarW = mode.solarW ?? 4250
        this.#record(method, pathname, true, 200)
        this.#sendRaw(
          res,
          200,
          `{"__proto__":{"polluted":true},"timestamp":${JSON.stringify(ts)},"solar_w":${String(solarW)}}`,
        )
        return
      }

      case 'oversized_body': {
        const targetBytes = mode.byteSize ?? 80_000
        this.#record(method, pathname, true, 200)
        const pad = 'x'.repeat(targetBytes)
        this.#sendRaw(
          res,
          200,
          `{"timestamp":${JSON.stringify(freshTs)},"solar_w":4250,"pad":${JSON.stringify(pad)}}`,
        )
        return
      }
    }
  }
}
