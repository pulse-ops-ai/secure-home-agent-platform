/**
 * Real Wyoming TCP JSONL protocol client (`WyomingPiperClient`) and disposable
 * offline loopback fixture server (`FakeWyomingPiperServer`).
 *
 * Evidence boundary:
 * - `WyomingPiperClient` speaks real Wyoming JSONL + binary PCM TCP framing.
 * - `FakeWyomingPiperServer` is a disposable offline test fixture emitting
 *   deterministic synthetic PCM bytes — NOT genuine neural Piper TTS speech
 *   synthesis.
 *
 * Wire protocol (Home Assistant / Wyoming):
 *   1. UTF-8 JSON header line terminated by `\n`:
 *        {"type":"<event>","data":{...},"data_length":<opt>,"payload_length":<opt>}\n
 *   2. Optional `data_length` UTF-8 JSON bytes (merged into `data` when present).
 *   3. Optional `payload_length` raw binary payload bytes (PCM audio for `audio-chunk`).
 *
 * Client -> Server: `synthesize`
 * Server -> Client: `audio-start` -> one or more `audio-chunk` -> `audio-stop`
 *
 * Uses strictly Node 24 built-ins (`node:net`, `node:crypto`) with zero
 * third-party npm dependencies.
 */
import { createHash } from 'node:crypto'
import { createConnection, createServer, type Server, type Socket } from 'node:net'

const MAX_HEADER_LINE_BYTES = 16_384
const MAX_EVENT_DATA_BYTES = 65_536
const MAX_CHUNK_PAYLOAD_BYTES = 524_288
const MAX_TOTAL_AUDIO_BYTES = 4_194_304
const MAX_SYNTHESIS_TEXT_LENGTH = 2_048
const DEFAULT_TIMEOUT_MS = 3_000
const MIN_TIMEOUT_MS = 50
const MAX_TIMEOUT_MS = 30_000
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

export type WyomingProtocolErrorCode =
  | 'INVALID_CONFIG'
  | 'INVALID_INPUT'
  | 'CONNECTION_ERROR'
  | 'TIMEOUT'
  | 'PROTOCOL_ERROR'
  | 'REMOTE_ERROR'

export class WyomingProtocolError extends Error {
  public readonly code: WyomingProtocolErrorCode

  public constructor(code: WyomingProtocolErrorCode, message: string) {
    super(`Wyoming Piper protocol error (${code}): ${message}`)
    this.name = 'WyomingProtocolError'
    this.code = code
  }
}

export interface WyomingAudioFormat {
  readonly rate: number
  readonly width: number
  readonly channels: number
}

export interface WyomingSynthesizeResult {
  readonly text: string
  readonly voiceName?: string
  readonly audio: Buffer
  readonly audioBytes: number
  readonly chunkCount: number
  readonly format: WyomingAudioFormat
  readonly audioSha256: string
}

export interface WyomingPiperClientOptions {
  readonly host: string
  readonly port: number
  readonly voiceName?: string
  readonly timeoutMs?: number
}

export interface WyomingSynthesizeOptions {
  readonly voiceName?: string
  readonly timeoutMs?: number
}

interface ParsedWyomingEvent {
  readonly type: string
  readonly data: Readonly<Record<string, unknown>>
  readonly payload: Buffer
}

function hasForbiddenPrototypeKey(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenPrototypeKey(item, depth + 1))
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return true
    }
    if (hasForbiddenPrototypeKey((value as Record<string, unknown>)[key], depth + 1)) {
      return true
    }
  }
  return false
}

function parseSafeJsonRecord(rawUtf8: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawUtf8)
  } catch {
    throw new WyomingProtocolError('PROTOCOL_ERROR', 'Malformed JSON in Wyoming frame')
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    hasForbiddenPrototypeKey(parsed)
  ) {
    throw new WyomingProtocolError('PROTOCOL_ERROR', 'Wyoming frame must be a safe JSON object')
  }
  return parsed as Record<string, unknown>
}

function parseNonNegativeSafeInt(raw: unknown, field: string, max: number): number {
  if (raw === undefined) {
    return 0
  }
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > max) {
    throw new WyomingProtocolError(
      'PROTOCOL_ERROR',
      `Wyoming field "${field}" must be an integer between 0 and ${String(max)}`,
    )
  }
  return raw
}

function parsePositiveSafeInt(raw: unknown, field: string, max: number): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > max) {
    throw new WyomingProtocolError(
      'PROTOCOL_ERROR',
      `Wyoming field "${field}" must be an integer between 1 and ${String(max)}`,
    )
  }
  return raw
}

/**
 * Incremental Wyoming TCP stream frame decoder handling arbitrary chunk
 * boundaries across JSONL headers, optional trailing JSON data blocks, and
 * raw binary audio payloads.
 */
class WyomingEventStreamDecoder {
  #buffer: Buffer = Buffer.alloc(0)
  #pendingHeader:
    | {
        readonly type: string
        readonly inlineData: Record<string, unknown>
        readonly dataLength: number
        readonly payloadLength: number
      }
    | undefined

  public push(chunk: Buffer): readonly ParsedWyomingEvent[] {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk])
    const events: ParsedWyomingEvent[] = []

    while (true) {
      if (this.#pendingHeader === undefined) {
        const newlineIdx = this.#buffer.indexOf(0x0a)
        if (newlineIdx === -1) {
          if (this.#buffer.length > MAX_HEADER_LINE_BYTES) {
            throw new WyomingProtocolError(
              'PROTOCOL_ERROR',
              'Wyoming header line exceeded maximum allowed length',
            )
          }
          break
        }
        if (newlineIdx > MAX_HEADER_LINE_BYTES) {
          throw new WyomingProtocolError(
            'PROTOCOL_ERROR',
            'Wyoming header line exceeded maximum allowed length',
          )
        }

        const headerLine = this.#buffer.subarray(0, newlineIdx).toString('utf8').replace(/\r$/, '')
        this.#buffer = this.#buffer.subarray(newlineIdx + 1)

        const headerObj = parseSafeJsonRecord(headerLine)
        const eventType = headerObj['type']
        if (typeof eventType !== 'string' || eventType.trim().length === 0) {
          throw new WyomingProtocolError('PROTOCOL_ERROR', 'Wyoming event missing string "type"')
        }

        const rawData = headerObj['data']
        let inlineData: Record<string, unknown> = {}
        if (rawData !== undefined) {
          if (typeof rawData !== 'object' || rawData === null || Array.isArray(rawData)) {
            throw new WyomingProtocolError(
              'PROTOCOL_ERROR',
              'Wyoming event "data" must be a JSON object',
            )
          }
          inlineData = rawData as Record<string, unknown>
        }

        const dataLength = parseNonNegativeSafeInt(
          headerObj['data_length'],
          'data_length',
          MAX_EVENT_DATA_BYTES,
        )
        const payloadLength = parseNonNegativeSafeInt(
          headerObj['payload_length'],
          'payload_length',
          MAX_CHUNK_PAYLOAD_BYTES,
        )

        this.#pendingHeader = {
          type: eventType,
          inlineData,
          dataLength,
          payloadLength,
        }
      }

      const pending = this.#pendingHeader
      const neededBytes = pending.dataLength + pending.payloadLength
      if (this.#buffer.length < neededBytes) {
        break
      }

      let mergedData: Record<string, unknown> = { ...pending.inlineData }
      if (pending.dataLength > 0) {
        const extraDataUtf8 = this.#buffer.subarray(0, pending.dataLength).toString('utf8')
        const extraObj = parseSafeJsonRecord(extraDataUtf8)
        mergedData = { ...mergedData, ...extraObj }
      }

      const payload =
        pending.payloadLength > 0
          ? Buffer.from(
              this.#buffer.subarray(pending.dataLength, pending.dataLength + pending.payloadLength),
            )
          : Buffer.alloc(0)

      this.#buffer = this.#buffer.subarray(neededBytes)
      this.#pendingHeader = undefined

      events.push(
        Object.freeze({
          type: pending.type,
          data: Object.freeze(mergedData),
          payload,
        }),
      )
    }

    return events
  }

  public hasUnfinishedBytes(): boolean {
    return this.#pendingHeader !== undefined || this.#buffer.length > 0
  }
}

export function encodeWyomingEventFrame(
  type: string,
  data?: Readonly<Record<string, unknown>>,
  payload?: Buffer,
): Buffer {
  const header: Record<string, unknown> = { type }
  if (data !== undefined) {
    header['data'] = data
  }
  if (payload !== undefined && payload.length > 0) {
    header['payload_length'] = payload.length
  }
  const headerBuf = Buffer.from(`${JSON.stringify(header)}\n`, 'utf8')
  if (payload !== undefined && payload.length > 0) {
    return Buffer.concat([headerBuf, payload])
  }
  return headerBuf
}

function validateSynthesisText(rawText: string): string {
  if (typeof rawText !== 'string') {
    throw new WyomingProtocolError('INVALID_INPUT', 'Synthesis text must be a string')
  }
  const trimmed = rawText.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_SYNTHESIS_TEXT_LENGTH ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    throw new WyomingProtocolError(
      'INVALID_INPUT',
      'Synthesis text must be non-empty, bounded, and free of control characters',
    )
  }
  return trimmed
}

function validateVoiceName(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 128 || CONTROL_CHAR_RE.test(trimmed)) {
    throw new WyomingProtocolError(
      'INVALID_CONFIG',
      'Voice name must be a non-empty string without control characters',
    )
  }
  return trimmed
}

function validateTimeoutMs(raw: number | undefined, fallback: number): number {
  const resolved = raw ?? fallback
  if (
    typeof resolved !== 'number' ||
    !Number.isSafeInteger(resolved) ||
    resolved < MIN_TIMEOUT_MS ||
    resolved > MAX_TIMEOUT_MS
  ) {
    throw new WyomingProtocolError(
      'INVALID_CONFIG',
      `timeoutMs must be an integer between ${String(MIN_TIMEOUT_MS)} and ${String(MAX_TIMEOUT_MS)}`,
    )
  }
  return resolved
}

/**
 * Local Wyoming Piper TTS TCP client speaking the Wyoming JSONL event protocol.
 */
export class WyomingPiperClient {
  readonly #host: string
  readonly #port: number
  readonly #voiceName: string | undefined
  readonly #timeoutMs: number

  public constructor(options: WyomingPiperClientOptions) {
    if (
      typeof options.host !== 'string' ||
      options.host.trim().length === 0 ||
      CONTROL_CHAR_RE.test(options.host)
    ) {
      throw new WyomingProtocolError('INVALID_CONFIG', 'host must be a non-empty hostname or IP')
    }
    if (
      typeof options.port !== 'number' ||
      !Number.isSafeInteger(options.port) ||
      options.port < 1 ||
      options.port > 65_535
    ) {
      throw new WyomingProtocolError('INVALID_CONFIG', 'port must be an integer in 1..65535')
    }
    this.#host = options.host.trim()
    this.#port = options.port
    this.#voiceName = validateVoiceName(options.voiceName)
    this.#timeoutMs = validateTimeoutMs(options.timeoutMs, DEFAULT_TIMEOUT_MS)
    Object.freeze(this)
  }

  public get host(): string {
    return this.#host
  }

  public get port(): number {
    return this.#port
  }

  public synthesize(
    rawText: string,
    options: WyomingSynthesizeOptions = {},
  ): Promise<WyomingSynthesizeResult> {
    let text: string
    let voiceName: string | undefined
    let timeoutMs: number
    try {
      text = validateSynthesisText(rawText)
      voiceName = validateVoiceName(options.voiceName ?? this.#voiceName)
      timeoutMs = validateTimeoutMs(options.timeoutMs, this.#timeoutMs)
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }

    return new Promise<WyomingSynthesizeResult>((resolve, reject) => {
      const decoder = new WyomingEventStreamDecoder()
      const audioChunks: Buffer[] = []
      let totalAudioBytes = 0
      let audioFormat: WyomingAudioFormat | undefined
      let settled = false

      const socket = createConnection({ host: this.#host, port: this.#port })

      const finish = (error?: Error, result?: WyomingSynthesizeResult): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        socket.removeAllListeners()
        socket.on('error', () => undefined)
        if (!socket.destroyed) {
          socket.destroy()
        }
        if (error !== undefined) {
          reject(error)
        } else if (result !== undefined) {
          resolve(result)
        }
      }

      const timer = setTimeout(() => {
        finish(
          new WyomingProtocolError(
            'TIMEOUT',
            `Wyoming Piper synthesis timed out after ${String(timeoutMs)}ms`,
          ),
        )
      }, timeoutMs)

      socket.once('connect', () => {
        const data: Record<string, unknown> = { text }
        if (voiceName !== undefined) {
          data['voice'] = { name: voiceName }
        }
        const frame = encodeWyomingEventFrame('synthesize', data)
        socket.write(frame)
      })

      socket.on('data', (chunk: Buffer) => {
        let events: readonly ParsedWyomingEvent[]
        try {
          events = decoder.push(chunk)
        } catch (error: unknown) {
          finish(
            error instanceof WyomingProtocolError
              ? error
              : new WyomingProtocolError('PROTOCOL_ERROR', 'Failed to decode Wyoming stream'),
          )
          return
        }

        for (const event of events) {
          if (event.type === 'error') {
            const rawRemoteText = typeof event.data['text'] === 'string' ? event.data['text'] : ''
            const sanitizedRemoteText = rawRemoteText
              .replace(/[\u0000-\u001f\u007f]/g, ' ')
              .trim()
              .slice(0, 128)
            const remoteText =
              sanitizedRemoteText.length > 0
                ? sanitizedRemoteText
                : 'Wyoming TTS server returned an error'
            finish(new WyomingProtocolError('REMOTE_ERROR', remoteText))
            return
          }

          if (event.type === 'audio-start') {
            try {
              const rate = parsePositiveSafeInt(event.data['rate'], 'rate', 192_000)
              const width = parsePositiveSafeInt(event.data['width'], 'width', 8)
              const channels = parsePositiveSafeInt(event.data['channels'], 'channels', 8)
              audioFormat = Object.freeze({ rate, width, channels })
            } catch (error: unknown) {
              finish(
                error instanceof WyomingProtocolError
                  ? error
                  : new WyomingProtocolError('PROTOCOL_ERROR', 'Invalid audio-start metadata'),
              )
              return
            }
            continue
          }

          if (event.type === 'audio-chunk') {
            if (audioFormat === undefined) {
              finish(
                new WyomingProtocolError(
                  'PROTOCOL_ERROR',
                  'Received audio-chunk before audio-start',
                ),
              )
              return
            }
            if (event.payload.length === 0) {
              continue
            }
            totalAudioBytes += event.payload.length
            if (totalAudioBytes > MAX_TOTAL_AUDIO_BYTES) {
              finish(
                new WyomingProtocolError(
                  'PROTOCOL_ERROR',
                  'Wyoming audio stream exceeded maximum allowed byte size',
                ),
              )
              return
            }
            audioChunks.push(event.payload)
            continue
          }

          if (event.type === 'audio-stop') {
            if (audioFormat === undefined || totalAudioBytes === 0) {
              finish(
                new WyomingProtocolError(
                  'PROTOCOL_ERROR',
                  'Received audio-stop without valid audio stream payload',
                ),
              )
              return
            }
            const audio = Buffer.concat(audioChunks)
            const audioSha256 = createHash('sha256').update(audio).digest('hex')
            finish(
              undefined,
              Object.freeze({
                text,
                ...(voiceName !== undefined ? { voiceName } : {}),
                audio,
                audioBytes: audio.length,
                chunkCount: audioChunks.length,
                format: audioFormat,
                audioSha256,
              }),
            )
            return
          }
        }
      })

      socket.once('error', (err: Error) => {
        finish(new WyomingProtocolError('CONNECTION_ERROR', err.message))
      })

      socket.once('end', () => {
        if (!settled) {
          finish(
            new WyomingProtocolError(
              'PROTOCOL_ERROR',
              'Wyoming Piper server closed connection before audio-stop',
            ),
          )
        }
      })

      socket.once('close', () => {
        if (!settled) {
          finish(
            new WyomingProtocolError(
              'PROTOCOL_ERROR',
              'Wyoming Piper socket closed before audio-stop',
            ),
          )
        }
      })
    })
  }
}

export type FakeWyomingPiperFaultMode = 'healthy' | 'error' | 'disconnect' | 'timeout'

export interface FakeWyomingPiperRecordedRequest {
  readonly text: string
  readonly voiceName?: string
  readonly receivedAt: string
  readonly synthesizedBytes: number
  readonly faultMode: FakeWyomingPiperFaultMode
}

export interface FakeWyomingPiperServerOptions {
  readonly defaultVoiceName?: string
  readonly rate?: number
  readonly width?: number
  readonly channels?: number
  readonly faultMode?: FakeWyomingPiperFaultMode
  readonly timeoutDelayMs?: number
}

function synthesizeDeterministicPcm(text: string, format: WyomingAudioFormat): Buffer {
  // Generate deterministic non-zero 16-bit PCM frames derived from text digest.
  const digest = createHash('sha256').update(text, 'utf8').digest()
  const frameSize = format.width * format.channels
  const sampleFrames = Math.max(64, Math.min(1024, text.length * 8))
  const byteLength = sampleFrames * frameSize
  const pcm = Buffer.alloc(byteLength)
  for (let i = 0; i < byteLength; i += 1) {
    const seedByte = digest[i % digest.length] ?? 0x5a
    pcm[i] = (seedByte + i) & 0xff
  }
  return pcm
}

/**
 * Disposable loopback TCP fixture implementing Wyoming JSONL framing
 * (`synthesize` -> `audio-start` / `audio-chunk` / `audio-stop`) with
 * deterministic synthetic PCM payloads (NOT neural Piper TTS synthesis) for
 * offline vertical-slice testing and demonstrations.
 */
export class FakeWyomingPiperServer {
  readonly #format: WyomingAudioFormat
  readonly #defaultVoiceName: string
  readonly #timeoutDelayMs: number
  readonly #recordedRequests: FakeWyomingPiperRecordedRequest[] = []
  readonly #activeSockets = new Set<Socket>()
  readonly #pendingTimers = new Set<ReturnType<typeof setTimeout>>()

  #faultMode: FakeWyomingPiperFaultMode
  #server: Server | undefined
  #host: string | undefined
  #port: number | undefined

  public constructor(options: FakeWyomingPiperServerOptions = {}) {
    this.#format = Object.freeze({
      rate: options.rate ?? 22_050,
      width: options.width ?? 2,
      channels: options.channels ?? 1,
    })
    this.#defaultVoiceName = options.defaultVoiceName ?? 'en_US-lessac-medium'
    this.#faultMode = options.faultMode ?? 'healthy'
    this.#timeoutDelayMs = options.timeoutDelayMs ?? 5_000
  }

  public get host(): string {
    if (this.#host === undefined) {
      throw new Error('FakeWyomingPiperServer is not started')
    }
    return this.#host
  }

  public get port(): number {
    if (this.#port === undefined) {
      throw new Error('FakeWyomingPiperServer is not started')
    }
    return this.#port
  }

  public setFaultMode(mode: FakeWyomingPiperFaultMode): void {
    this.#faultMode = mode
  }

  public getFaultMode(): FakeWyomingPiperFaultMode {
    return this.#faultMode
  }

  public getSynthesizedRequests(): readonly FakeWyomingPiperRecordedRequest[] {
    return Object.freeze([...this.#recordedRequests])
  }

  public resetRecordedRequests(): void {
    this.#recordedRequests.length = 0
  }

  public async start(): Promise<{ readonly host: string; readonly port: number }> {
    if (this.#server !== undefined && this.#host !== undefined && this.#port !== undefined) {
      return { host: this.#host, port: this.#port }
    }

    const server = createServer((socket) => {
      this.#handleConnection(socket)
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
      throw new Error('FakeWyomingPiperServer failed to resolve ephemeral TCP port')
    }

    this.#server = server
    this.#host = '127.0.0.1'
    this.#port = address.port
    return { host: this.#host, port: this.#port }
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
    this.#host = undefined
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

  #handleConnection(socket: Socket): void {
    this.#activeSockets.add(socket)
    const decoder = new WyomingEventStreamDecoder()

    const cleanup = (): void => {
      this.#activeSockets.delete(socket)
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)

    socket.on('data', (chunk: Buffer) => {
      let events: readonly ParsedWyomingEvent[]
      try {
        events = decoder.push(chunk)
      } catch {
        if (!socket.destroyed) {
          socket.write(encodeWyomingEventFrame('error', { text: 'Malformed Wyoming frame' }))
          socket.end()
        }
        return
      }

      for (const event of events) {
        if (event.type !== 'synthesize') {
          if (!socket.destroyed) {
            socket.write(
              encodeWyomingEventFrame('error', {
                text: `Unsupported Wyoming event type "${event.type}"`,
              }),
            )
            socket.end()
          }
          return
        }

        const rawText = typeof event.data['text'] === 'string' ? event.data['text'] : ''
        const voiceObj =
          typeof event.data['voice'] === 'object' &&
          event.data['voice'] !== null &&
          !Array.isArray(event.data['voice'])
            ? (event.data['voice'] as Record<string, unknown>)
            : undefined
        const voiceName =
          typeof voiceObj?.['name'] === 'string' ? voiceObj['name'] : this.#defaultVoiceName
        const mode = this.#faultMode

        if (mode === 'disconnect') {
          this.#recordedRequests.push(
            Object.freeze({
              text: rawText,
              voiceName,
              receivedAt: new Date().toISOString(),
              synthesizedBytes: 0,
              faultMode: mode,
            }),
          )
          socket.destroy()
          return
        }

        if (mode === 'error') {
          this.#recordedRequests.push(
            Object.freeze({
              text: rawText,
              voiceName,
              receivedAt: new Date().toISOString(),
              synthesizedBytes: 0,
              faultMode: mode,
            }),
          )
          socket.write(encodeWyomingEventFrame('error', { text: 'Synthetic Piper TTS failure' }))
          socket.end()
          return
        }

        if (mode === 'timeout') {
          this.#recordedRequests.push(
            Object.freeze({
              text: rawText,
              voiceName,
              receivedAt: new Date().toISOString(),
              synthesizedBytes: 0,
              faultMode: mode,
            }),
          )
          const timer = setTimeout(() => {
            this.#pendingTimers.delete(timer)
            if (!socket.destroyed) {
              socket.destroy()
            }
          }, this.#timeoutDelayMs)
          this.#pendingTimers.add(timer)
          socket.once('close', () => {
            if (this.#pendingTimers.has(timer)) {
              clearTimeout(timer)
              this.#pendingTimers.delete(timer)
            }
          })
          return
        }

        if (rawText.trim().length === 0) {
          socket.write(encodeWyomingEventFrame('error', { text: 'Empty synthesis text' }))
          socket.end()
          return
        }

        const pcm = synthesizeDeterministicPcm(rawText, this.#format)
        const midpoint = Math.floor(pcm.length / 2)
        const firstHalf = pcm.subarray(0, midpoint)
        const secondHalf = pcm.subarray(midpoint)

        this.#recordedRequests.push(
          Object.freeze({
            text: rawText,
            voiceName,
            receivedAt: new Date().toISOString(),
            synthesizedBytes: pcm.length,
            faultMode: mode,
          }),
        )

        socket.write(
          encodeWyomingEventFrame('audio-start', {
            rate: this.#format.rate,
            width: this.#format.width,
            channels: this.#format.channels,
          }),
        )
        socket.write(
          encodeWyomingEventFrame(
            'audio-chunk',
            {
              rate: this.#format.rate,
              width: this.#format.width,
              channels: this.#format.channels,
            },
            firstHalf,
          ),
        )
        socket.write(
          encodeWyomingEventFrame(
            'audio-chunk',
            {
              rate: this.#format.rate,
              width: this.#format.width,
              channels: this.#format.channels,
            },
            secondHalf,
          ),
        )
        socket.write(encodeWyomingEventFrame('audio-stop', {}))
        socket.end()
      }
    })
  }
}
