import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { type Duplex } from 'node:stream'

import { type HaEntityState } from './protocol.js'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

const OPCODE_CONTINUATION = 0x0
const OPCODE_TEXT = 0x1
const OPCODE_CLOSE = 0x8
const OPCODE_PING = 0x9
const OPCODE_PONG = 0xa

const MAX_CLIENT_FRAME_BYTES = 1_048_576

export interface SyntheticEntityDisplayItem {
  readonly ei: string
  readonly di?: string
  readonly ai?: string
  readonly en?: string
  readonly pl?: string
  readonly ec?: number
  readonly ha?: boolean
  readonly hb?: boolean
  readonly lb?: readonly string[]
}

export interface SyntheticEntityRegistryDisplayPayload {
  readonly entity_categories?: Readonly<Record<string, string>>
  readonly entities: readonly SyntheticEntityDisplayItem[]
}

export interface SyntheticDeviceRegistryItem {
  readonly id: string
  readonly area_id?: string | null
  readonly name?: string | null
  readonly name_by_user?: string | null
  readonly manufacturer?: string | null
  readonly model?: string | null
  readonly sw_version?: string | null
  readonly hw_version?: string | null
  readonly disabled_by?: string | null
  readonly via_device_id?: string | null
  readonly labels?: readonly string[]
}

export interface SyntheticAreaRegistryItem {
  readonly area_id: string
  readonly name: string
  readonly floor_id?: string | null
  readonly icon?: string | null
  readonly aliases?: readonly string[]
  readonly labels?: readonly string[]
}

export interface RecordedHaClientFrame {
  readonly connectionId: number
  readonly type: string
  readonly id?: number
  readonly eventType?: string
  readonly authMatched?: boolean
}

export interface FakeHomeAssistantServerOptions {
  readonly acceptedTokens: readonly string[]
  readonly haVersion?: string
  readonly initialStates?: readonly HaEntityState[]
  readonly entityRegistry?: SyntheticEntityRegistryDisplayPayload
  readonly deviceRegistry?: readonly SyntheticDeviceRegistryItem[]
  readonly areaRegistry?: readonly SyntheticAreaRegistryItem[]
  readonly dropPings?: boolean
  readonly authInvalidMessage?: string
  readonly onGetStates?: (context: {
    readonly connectionId: number
    readonly subscriptionId: number | undefined
    readonly reply: (overrideStates?: readonly HaEntityState[]) => void
  }) => void
  readonly onAuth?: (context: {
    readonly connectionId: number
    readonly matched: boolean
    readonly reply: () => void
  }) => void
  readonly commandErrors?: Readonly<
    Record<string, { readonly code: string; readonly message: string }>
  >
}

interface ActiveWsConnection {
  readonly id: number
  readonly socket: Duplex
  authenticated: boolean
  stateChangedSubscriptionId: number | undefined
  closed: boolean
  receiveBuffer: Buffer
  fragmentedChunks: Buffer[]
  fragmentedOpcode: number | undefined
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

function constantTimeMatchesAny(candidate: string, allowed: readonly string[]): boolean {
  const candidateDigest = sha256Digest(candidate)
  let matched = false
  for (const expected of allowed) {
    if (timingSafeEqual(candidateDigest, sha256Digest(expected))) {
      matched = true
    }
  }
  return matched
}

function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  const payloadLength = payload.length
  let header: Buffer

  if (payloadLength < 126) {
    header = Buffer.alloc(2)
    header[0] = 0x80 | opcode
    header[1] = payloadLength
  } else if (payloadLength <= 0xffff) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(payloadLength, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(payloadLength), 2)
  }

  return Buffer.concat([header, payload])
}

function encodeClosePayload(code: number, reason: string): Buffer {
  const reasonBytes = Buffer.from(reason, 'utf8')
  const buf = Buffer.alloc(2 + reasonBytes.length)
  buf.writeUInt16BE(code, 0)
  reasonBytes.copy(buf, 2)
  return buf
}

/**
 * Self-contained, zero-dependency RFC 6455 synthetic Home Assistant WebSocket
 * server fixture built purely on `node:http` and `node:crypto` for offline
 * verification of `ReadOnlyHomeAssistantClient` (Issue #29).
 */
export class FakeHomeAssistantServer {
  readonly #haVersion: string
  readonly #states = new Map<string, HaEntityState>()
  readonly #connections = new Set<ActiveWsConnection>()
  readonly #receivedFrames: RecordedHaClientFrame[] = []
  readonly #commandErrors: Map<string, { readonly code: string; readonly message: string }>

  #acceptedTokens: string[]
  #entityRegistry: SyntheticEntityRegistryDisplayPayload
  #deviceRegistry: readonly SyntheticDeviceRegistryItem[]
  #areaRegistry: readonly SyntheticAreaRegistryItem[]
  #dropPings: boolean
  #authInvalidMessage: string
  #onGetStates: FakeHomeAssistantServerOptions['onGetStates']
  #onAuth: FakeHomeAssistantServerOptions['onAuth']

  #server: Server | undefined
  #url: string | undefined
  #port: number | undefined
  #nextConnectionId = 1

  public constructor(options: FakeHomeAssistantServerOptions) {
    this.#acceptedTokens = [...options.acceptedTokens]
    this.#haVersion = options.haVersion ?? '2026.4.0-synthetic'
    this.#entityRegistry = options.entityRegistry ?? {
      entity_categories: { '0': 'config', '1': 'diagnostic' },
      entities: [],
    }
    this.#deviceRegistry = [...(options.deviceRegistry ?? [])]
    this.#areaRegistry = [...(options.areaRegistry ?? [])]
    this.#dropPings = options.dropPings === true
    this.#authInvalidMessage = options.authInvalidMessage ?? 'Invalid access token or password'
    this.#onGetStates = options.onGetStates
    this.#onAuth = options.onAuth
    this.#commandErrors = new Map(Object.entries(options.commandErrors ?? {}))

    for (const state of options.initialStates ?? []) {
      this.#states.set(state.entity_id, state)
    }
  }

  public get url(): string {
    if (this.#url === undefined) {
      throw new Error('FakeHomeAssistantServer is not started')
    }
    return this.#url
  }

  public get port(): number {
    if (this.#port === undefined) {
      throw new Error('FakeHomeAssistantServer is not started')
    }
    return this.#port
  }

  public async start(): Promise<{ readonly url: string; readonly port: number }> {
    if (this.#server !== undefined && this.#url !== undefined && this.#port !== undefined) {
      return { url: this.#url, port: this.#port }
    }

    const server = createServer((_req, res) => {
      res.statusCode = 426
      res.setHeader('content-type', 'text/plain')
      res.end('Upgrade Required')
    })

    server.on('upgrade', (req, socket, head) => {
      this.#handleUpgrade(req, socket, head)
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
      throw new Error('FakeHomeAssistantServer failed to resolve ephemeral TCP port')
    }

    this.#server = server
    this.#port = address.port
    this.#url = `ws://127.0.0.1:${String(address.port)}/api/websocket`
    return { url: this.#url, port: this.#port }
  }

  public async stop(): Promise<void> {
    for (const conn of Array.from(this.#connections)) {
      this.#destroyConnection(conn)
    }
    this.#connections.clear()

    const server = this.#server
    this.#server = undefined
    this.#url = undefined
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

  public setAcceptedTokens(tokens: readonly string[]): void {
    this.#acceptedTokens = [...tokens]
  }

  public setDropPings(drop: boolean): void {
    this.#dropPings = drop
  }

  public setAuthInvalidMessage(message: string): void {
    this.#authInvalidMessage = message
  }

  public setOnGetStates(handler: FakeHomeAssistantServerOptions['onGetStates']): void {
    this.#onGetStates = handler
  }

  public setOnAuth(handler: FakeHomeAssistantServerOptions['onAuth']): void {
    this.#onAuth = handler
  }

  public sendRawFrameToAll(payload: unknown): void {
    const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const textBytes = Buffer.from(serialized, 'utf8')
    const frame = encodeServerFrame(OPCODE_TEXT, textBytes)
    for (const conn of this.#connections) {
      if (!conn.closed && !conn.socket.destroyed) {
        conn.socket.write(frame)
      }
    }
  }

  public setCommandError(
    commandType: string,
    error: { readonly code: string; readonly message: string } | undefined,
  ): void {
    if (error === undefined) {
      this.#commandErrors.delete(commandType)
    } else {
      this.#commandErrors.set(commandType, error)
    }
  }

  public setStates(states: readonly HaEntityState[]): void {
    this.#states.clear()
    for (const state of states) {
      this.#states.set(state.entity_id, state)
    }
  }

  public pushStateChange(
    entityId: string,
    newState: HaEntityState | null,
    timeFired = new Date().toISOString(),
  ): void {
    const oldState = this.#states.get(entityId) ?? null
    if (newState === null) {
      this.#states.delete(entityId)
    } else {
      this.#states.set(entityId, newState)
    }

    for (const conn of this.#connections) {
      if (!conn.authenticated || conn.stateChangedSubscriptionId === undefined || conn.closed) {
        continue
      }
      this.#sendJson(conn, {
        id: conn.stateChangedSubscriptionId,
        type: 'event',
        event: {
          event_type: 'state_changed',
          time_fired: timeFired,
          origin: 'LOCAL',
          data: {
            entity_id: entityId,
            old_state: oldState,
            new_state: newState,
          },
        },
      })
    }
  }

  public dropAllConnections(code = 1012, reason = 'synthetic_drop'): void {
    for (const conn of Array.from(this.#connections)) {
      if (!conn.closed && !conn.socket.destroyed) {
        try {
          conn.socket.write(encodeServerFrame(OPCODE_CLOSE, encodeClosePayload(code, reason)))
        } catch {
          // Ignore write errors during forced disconnect.
        }
      }
      this.#destroyConnection(conn)
    }
  }

  public getReceivedFrames(): readonly RecordedHaClientFrame[] {
    return Object.freeze([...this.#receivedFrames])
  }

  public getReceivedCommandTypes(): readonly string[] {
    return Object.freeze(this.#receivedFrames.map((frame) => frame.type))
  }

  public getTotalConnectionCount(): number {
    return this.#nextConnectionId - 1
  }

  public getActiveConnectionCount(): number {
    return this.#connections.size
  }

  // -------------------------------------------------------------------------
  // RFC 6455 framing & Home Assistant synthetic command dispatcher
  // -------------------------------------------------------------------------

  #handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const upgradeHeader = req.headers.upgrade?.toLowerCase()
    const keyHeader = req.headers['sec-websocket-key']

    if (upgradeHeader !== 'websocket' || typeof keyHeader !== 'string' || keyHeader.length === 0) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    const acceptKey = createHash('sha1').update(`${keyHeader}${WS_GUID}`, 'utf8').digest('base64')

    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n',
    ].join('\r\n')

    socket.write(responseHeaders)

    const conn: ActiveWsConnection = {
      id: this.#nextConnectionId,
      socket,
      authenticated: false,
      stateChangedSubscriptionId: undefined,
      closed: false,
      receiveBuffer: head.length > 0 ? Buffer.from(head) : Buffer.alloc(0),
      fragmentedChunks: [],
      fragmentedOpcode: undefined,
    }
    this.#nextConnectionId += 1
    this.#connections.add(conn)

    socket.on('data', (chunk: Buffer) => {
      if (conn.closed) return
      conn.receiveBuffer =
        conn.receiveBuffer.length === 0 ? chunk : Buffer.concat([conn.receiveBuffer, chunk])
      this.#drainFrames(conn)
    })

    const cleanup = (): void => {
      conn.closed = true
      this.#connections.delete(conn)
    }
    socket.on('close', cleanup)
    socket.on('end', cleanup)
    socket.on('error', cleanup)

    // Send Home Assistant initial greeting immediately upon WebSocket upgrade.
    this.#sendJson(conn, {
      type: 'auth_required',
      ha_version: this.#haVersion,
    })

    if (conn.receiveBuffer.length > 0) {
      this.#drainFrames(conn)
    }
  }

  #drainFrames(conn: ActiveWsConnection): void {
    while (!conn.closed && conn.receiveBuffer.length >= 2) {
      const b0 = conn.receiveBuffer[0]
      const b1 = conn.receiveBuffer[1]
      if (b0 === undefined || b1 === undefined) {
        return
      }

      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      const len7 = b1 & 0x7f

      let offset = 2
      let payloadLength = len7

      if (len7 === 126) {
        if (conn.receiveBuffer.length < 4) return
        payloadLength = conn.receiveBuffer.readUInt16BE(2)
        offset = 4
      } else if (len7 === 127) {
        if (conn.receiveBuffer.length < 10) return
        const bigLen = conn.receiveBuffer.readBigUInt64BE(2)
        if (bigLen > BigInt(MAX_CLIENT_FRAME_BYTES)) {
          this.#destroyConnection(conn)
          return
        }
        payloadLength = Number(bigLen)
        offset = 10
      }

      if (
        !Number.isSafeInteger(payloadLength) ||
        payloadLength < 0 ||
        payloadLength > MAX_CLIENT_FRAME_BYTES
      ) {
        this.#destroyConnection(conn)
        return
      }

      const maskLength = masked ? 4 : 0
      const totalLength = offset + maskLength + payloadLength
      if (conn.receiveBuffer.length < totalLength) {
        return
      }

      const maskKey = masked ? conn.receiveBuffer.subarray(offset, offset + 4) : undefined
      const payloadStart = offset + maskLength
      const rawPayload = conn.receiveBuffer.subarray(payloadStart, payloadStart + payloadLength)
      conn.receiveBuffer = conn.receiveBuffer.subarray(totalLength)

      const payload = Buffer.alloc(payloadLength)
      if (maskKey !== undefined) {
        for (let i = 0; i < payloadLength; i += 1) {
          const byte = rawPayload[i] ?? 0
          const maskByte = maskKey[i % 4] ?? 0
          payload[i] = byte ^ maskByte
        }
      } else {
        rawPayload.copy(payload)
      }

      this.#handleDecodedFrame(conn, fin, opcode, payload)
    }
  }

  #handleDecodedFrame(
    conn: ActiveWsConnection,
    fin: boolean,
    opcode: number,
    payload: Buffer,
  ): void {
    if (opcode === OPCODE_CLOSE) {
      if (!conn.closed && !conn.socket.destroyed) {
        try {
          conn.socket.write(encodeServerFrame(OPCODE_CLOSE, encodeClosePayload(1000, 'normal')))
        } catch {
          // Ignore close write errors.
        }
      }
      this.#destroyConnection(conn)
      return
    }

    if (opcode === OPCODE_PING) {
      if (!conn.closed && !conn.socket.destroyed) {
        conn.socket.write(encodeServerFrame(OPCODE_PONG, payload))
      }
      return
    }

    if (opcode === OPCODE_PONG) {
      return
    }

    if (opcode === OPCODE_TEXT) {
      if (fin) {
        this.#handleClientTextMessage(conn, payload.toString('utf8'))
      } else {
        conn.fragmentedOpcode = OPCODE_TEXT
        conn.fragmentedChunks = [payload]
      }
      return
    }

    if (opcode === OPCODE_CONTINUATION && conn.fragmentedOpcode === OPCODE_TEXT) {
      conn.fragmentedChunks.push(payload)
      if (fin) {
        const combined = Buffer.concat(conn.fragmentedChunks).toString('utf8')
        conn.fragmentedChunks = []
        conn.fragmentedOpcode = undefined
        this.#handleClientTextMessage(conn, combined)
      }
    }
  }

  #handleClientTextMessage(conn: ActiveWsConnection, rawText: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      this.#destroyConnection(conn)
      return
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      this.#destroyConnection(conn)
      return
    }

    const msg = parsed as Record<string, unknown>
    const msgType = typeof msg['type'] === 'string' ? msg['type'] : 'unknown'
    const msgId = typeof msg['id'] === 'number' ? msg['id'] : undefined

    if (msgType === 'auth') {
      const candidate = typeof msg['access_token'] === 'string' ? msg['access_token'] : ''
      const matched =
        candidate.length > 0 && constantTimeMatchesAny(candidate, this.#acceptedTokens)
      this.#receivedFrames.push(
        Object.freeze({
          connectionId: conn.id,
          type: 'auth',
          authMatched: matched,
        }),
      )

      const sendAuthReply = (): void => {
        if (conn.closed) return
        if (matched) {
          conn.authenticated = true
          this.#sendJson(conn, {
            type: 'auth_ok',
            ha_version: this.#haVersion,
          })
        } else {
          this.#sendJson(conn, {
            type: 'auth_invalid',
            message: this.#authInvalidMessage,
          })
          this.#destroyConnection(conn)
        }
      }

      if (this.#onAuth !== undefined) {
        this.#onAuth({
          connectionId: conn.id,
          matched,
          reply: sendAuthReply,
        })
      } else {
        sendAuthReply()
      }
      return
    }

    const eventType = typeof msg['event_type'] === 'string' ? msg['event_type'] : undefined
    this.#receivedFrames.push(
      Object.freeze({
        connectionId: conn.id,
        type: msgType,
        ...(msgId !== undefined ? { id: msgId } : {}),
        ...(eventType !== undefined ? { eventType } : {}),
      }),
    )

    if (!conn.authenticated || msgId === undefined) {
      this.#destroyConnection(conn)
      return
    }

    const configuredError = this.#commandErrors.get(msgType)
    if (configuredError !== undefined) {
      this.#sendJson(conn, {
        id: msgId,
        type: 'result',
        success: false,
        error: configuredError,
      })
      return
    }

    switch (msgType) {
      case 'ping':
        if (!this.#dropPings) {
          this.#sendJson(conn, { id: msgId, type: 'pong' })
        }
        break
      case 'get_states': {
        const replyGetStates = (overrideStates?: readonly HaEntityState[]): void => {
          if (conn.closed) return
          this.#sendJson(conn, {
            id: msgId,
            type: 'result',
            success: true,
            result:
              overrideStates !== undefined
                ? [...overrideStates]
                : Array.from(this.#states.values()),
          })
        }
        if (this.#onGetStates !== undefined) {
          this.#onGetStates({
            connectionId: conn.id,
            subscriptionId: conn.stateChangedSubscriptionId,
            reply: replyGetStates,
          })
        } else {
          replyGetStates()
        }
        break
      }
      case 'subscribe_events':
        if (eventType !== 'state_changed') {
          this.#sendJson(conn, {
            id: msgId,
            type: 'result',
            success: false,
            error: {
              code: 'unauthorized',
              message: 'Only state_changed subscriptions are permitted by synthetic server',
            },
          })
          return
        }
        conn.stateChangedSubscriptionId = msgId
        this.#sendJson(conn, {
          id: msgId,
          type: 'result',
          success: true,
          result: null,
        })
        break
      case 'config/entity_registry/list_for_display':
        this.#sendJson(conn, {
          id: msgId,
          type: 'result',
          success: true,
          result: this.#entityRegistry,
        })
        break
      case 'config/device_registry/list':
        this.#sendJson(conn, {
          id: msgId,
          type: 'result',
          success: true,
          result: this.#deviceRegistry,
        })
        break
      case 'config/area_registry/list':
        this.#sendJson(conn, {
          id: msgId,
          type: 'result',
          success: true,
          result: this.#areaRegistry,
        })
        break
      default:
        this.#sendJson(conn, {
          id: msgId,
          type: 'result',
          success: false,
          error: {
            code: 'unknown_command',
            message: `Synthetic server refused command type "${msgType}"`,
          },
        })
        break
    }
  }

  #sendJson(conn: ActiveWsConnection, payload: unknown): void {
    if (conn.closed || conn.socket.destroyed) {
      return
    }
    const textBytes = Buffer.from(JSON.stringify(payload), 'utf8')
    conn.socket.write(encodeServerFrame(OPCODE_TEXT, textBytes))
  }

  #destroyConnection(conn: ActiveWsConnection): void {
    conn.closed = true
    this.#connections.delete(conn)
    if (!conn.socket.destroyed) {
      conn.socket.destroy()
    }
  }
}
