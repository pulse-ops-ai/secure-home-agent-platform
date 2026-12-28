import { z } from 'zod'

import { assertValidAccessToken } from './credential.js'

/**
 * Closed compile-time and runtime allowlist of outbound Home Assistant
 * WebSocket command types permitted by the read-only client (Issue #29).
 *
 * Uses `config/entity_registry/list_for_display` rather than the admin-only
 * `config/entity_registry/list` command so a dedicated minimally-privileged
 * non-admin Home Assistant user can read entity/device/area topology.
 */
export const READ_ONLY_HA_COMMAND_TYPES = [
  'auth',
  'ping',
  'get_states',
  'subscribe_events',
  'config/entity_registry/list_for_display',
  'config/device_registry/list',
  'config/area_registry/list',
] as const

export type ReadOnlyHaCommandType = (typeof READ_ONLY_HA_COMMAND_TYPES)[number]

export const ALLOWED_HA_EVENT_SUBSCRIPTIONS = ['state_changed'] as const

export type AllowedHaEventSubscription = (typeof ALLOWED_HA_EVENT_SUBSCRIPTIONS)[number]

const READ_ONLY_COMMAND_TYPE_SET: ReadonlySet<string> = new Set(READ_ONLY_HA_COMMAND_TYPES)
const ALLOWED_EVENT_SUBSCRIPTION_SET: ReadonlySet<string> = new Set(ALLOWED_HA_EVENT_SUBSCRIPTIONS)

export interface HaAuthOutboundMessage {
  readonly type: 'auth'
  readonly access_token: string
}

export interface HaPingOutboundMessage {
  readonly id: number
  readonly type: 'ping'
}

export interface HaGetStatesOutboundMessage {
  readonly id: number
  readonly type: 'get_states'
}

export interface HaSubscribeStateChangedOutboundMessage {
  readonly id: number
  readonly type: 'subscribe_events'
  readonly event_type: 'state_changed'
}

export interface HaEntityRegistryDisplayOutboundMessage {
  readonly id: number
  readonly type: 'config/entity_registry/list_for_display'
}

export interface HaDeviceRegistryOutboundMessage {
  readonly id: number
  readonly type: 'config/device_registry/list'
}

export interface HaAreaRegistryOutboundMessage {
  readonly id: number
  readonly type: 'config/area_registry/list'
}

export type ReadOnlyHaOutboundMessage =
  | HaAuthOutboundMessage
  | HaPingOutboundMessage
  | HaGetStatesOutboundMessage
  | HaSubscribeStateChangedOutboundMessage
  | HaEntityRegistryDisplayOutboundMessage
  | HaDeviceRegistryOutboundMessage
  | HaAreaRegistryOutboundMessage

export type ReadOnlyProtocolViolationCode =
  | 'INVALID_FRAME'
  | 'FORBIDDEN_COMMAND_TYPE'
  | 'FORBIDDEN_EVENT_SUBSCRIPTION'
  | 'UNEXPECTED_PROPERTIES'
  | 'INVALID_COMMAND_ID'
  | 'INVALID_AUTH_PAYLOAD'

function sanitizeAttemptedLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  // Keep only safe identifier characters and bound length so error messages
  // can never echo embedded tokens or arbitrary payloads.
  const cleaned = trimmed.replace(/[^A-Za-z0-9_./:-]/g, '')
  return cleaned.length > 0 ? cleaned.slice(0, 64) : undefined
}

/**
 * Thrown whenever an outbound WebSocket payload falls outside the closed
 * read-only Home Assistant command allowlist. Never echoes credentials or raw
 * payload contents.
 */
export class ReadOnlyProtocolViolationError extends Error {
  public readonly code: ReadOnlyProtocolViolationCode
  public readonly attemptedType?: string

  public constructor(code: ReadOnlyProtocolViolationCode, detail: string, attemptedType?: string) {
    super(`Home Assistant read-only protocol violation (${code}): ${detail}`)
    this.name = 'ReadOnlyProtocolViolationError'
    this.code = code
    if (attemptedType !== undefined) {
      this.attemptedType = attemptedType
    }
  }
}

function assertOnlyKeys(
  record: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
  attemptedType: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      const safeKey = sanitizeAttemptedLabel(key)
      throw new ReadOnlyProtocolViolationError(
        'UNEXPECTED_PROPERTIES',
        safeKey !== undefined
          ? `outbound command "${attemptedType}" contains disallowed property "${safeKey}"`
          : `outbound command "${attemptedType}" contains a disallowed property`,
        attemptedType,
      )
    }
  }
}

function assertPositiveCommandId(id: unknown, attemptedType: string): number {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    throw new ReadOnlyProtocolViolationError(
      'INVALID_COMMAND_ID',
      `outbound command "${attemptedType}" requires a positive safe integer id`,
      attemptedType,
    )
  }
  return id
}

/**
 * Runtime allowlist guard enforced before every outbound WebSocket frame.
 * Rejects any actuation, service call, event firing, admin-only registry call,
 * unscoped event subscription, or extra field.
 */
export function assertReadOnlyOutboundMessage(payload: unknown): ReadOnlyHaOutboundMessage {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new ReadOnlyProtocolViolationError(
      'INVALID_FRAME',
      'outbound Home Assistant message must be a JSON object',
    )
  }

  const record = payload as Record<string, unknown>
  const rawType = record['type']
  if (typeof rawType !== 'string' || !READ_ONLY_COMMAND_TYPE_SET.has(rawType)) {
    const safeType = sanitizeAttemptedLabel(rawType)
    throw new ReadOnlyProtocolViolationError(
      'FORBIDDEN_COMMAND_TYPE',
      safeType !== undefined
        ? `outbound command type "${safeType}" is outside the closed read-only allowlist`
        : 'outbound message is missing an allowlisted read-only command type',
      safeType,
    )
  }

  const commandType = rawType as ReadOnlyHaCommandType

  if (commandType === 'auth') {
    assertOnlyKeys(record, new Set(['type', 'access_token']), 'auth')
    let validated: string
    try {
      validated = assertValidAccessToken(record['access_token'])
    } catch {
      throw new ReadOnlyProtocolViolationError(
        'INVALID_AUTH_PAYLOAD',
        'auth command requires a non-empty access token without control characters',
        'auth',
      )
    }
    return {
      type: 'auth',
      access_token: validated,
    }
  }

  const id = assertPositiveCommandId(record['id'], commandType)

  if (commandType === 'subscribe_events') {
    assertOnlyKeys(record, new Set(['id', 'type', 'event_type']), 'subscribe_events')
    const rawEventType = record['event_type']
    if (typeof rawEventType !== 'string' || !ALLOWED_EVENT_SUBSCRIPTION_SET.has(rawEventType)) {
      const safeEventType = sanitizeAttemptedLabel(rawEventType)
      throw new ReadOnlyProtocolViolationError(
        'FORBIDDEN_EVENT_SUBSCRIPTION',
        safeEventType !== undefined
          ? `subscribe_events is restricted to "state_changed"; "${safeEventType}" is forbidden`
          : 'subscribe_events requires explicit event_type "state_changed"',
        'subscribe_events',
      )
    }
    return {
      id,
      type: 'subscribe_events',
      event_type: 'state_changed',
    }
  }

  assertOnlyKeys(record, new Set(['id', 'type']), commandType)

  return {
    id,
    type: commandType,
  }
}

/**
 * Wire-level guard applied directly to the serialized JSON frame immediately
 * before calling `socket.send(...)`.
 */
export function assertReadOnlyOutboundFrame(rawJson: string): ReadOnlyHaOutboundMessage {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    throw new ReadOnlyProtocolViolationError(
      'INVALID_FRAME',
      'outbound WebSocket frame is not valid JSON',
    )
  }
  return assertReadOnlyOutboundMessage(parsed)
}

export function serializeReadOnlyOutboundMessage(message: ReadOnlyHaOutboundMessage): string {
  const validated = assertReadOnlyOutboundMessage(message)
  const serialized = JSON.stringify(validated)
  assertReadOnlyOutboundFrame(serialized)
  return serialized
}

// ---------------------------------------------------------------------------
// Inbound Home Assistant WebSocket protocol schemas & parsers
// ---------------------------------------------------------------------------

const MAX_ISO_TIMESTAMP_LENGTH = 64

const ISO_UTC_MICROS_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/

export interface ParsedIsoUtcMicros {
  /**
   * Canonical UTC ISO-8601 string compatible with `@secure-home/contracts`
   * `z.iso.datetime()`. Preserves 6 fractional microsecond digits whenever
   * sub-millisecond precision is non-zero, and 3 millisecond digits otherwise.
   */
  readonly isoUtc: string
  /** Canonical millisecond-precision UTC ISO-8601 string (3 fractional digits). */
  readonly isoUtcMillis: string
  /** Exact Unix epoch timestamp in integer microseconds (no float loss). */
  readonly epochMicros: bigint
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInUtcMonth(year: number, month: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28
    case 4:
    case 6:
    case 9:
    case 11:
      return 30
    default:
      return 31
  }
}

/**
 * Strictly linear-time RFC 3339 / ISO-8601 UTC timestamp parser preserving
 * exact integer microsecond (`bigint`) precision without floating-point loss
 * or millisecond truncation.
 *
 * Rejects naive timestamps without an explicit timezone designator and invalid
 * calendar dates (e.g., February 30).
 */
export function parseIsoUtcMicros(raw: string): ParsedIsoUtcMicros | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_ISO_TIMESTAMP_LENGTH) {
    return undefined
  }
  const match = ISO_UTC_MICROS_PATTERN.exec(trimmed)
  if (match === null) {
    return undefined
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInUtcMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return undefined
  }

  let offsetMinutes = 0
  if (match[8] === undefined) {
    const offsetSign = match[9] === '-' ? -1 : 1
    const offsetHours = Number(match[10])
    const offsetMins = Number(match[11])
    if (offsetHours > 23 || offsetMins > 59) {
      return undefined
    }
    offsetMinutes = offsetSign * (offsetHours * 60 + offsetMins)
  }

  const utcDate = new Date(0)
  utcDate.setUTCFullYear(year, month - 1, day)
  utcDate.setUTCHours(hour, minute, second, 0)
  const baseMs = utcDate.getTime() - offsetMinutes * 60_000
  if (!Number.isSafeInteger(baseMs)) {
    return undefined
  }

  const fracRaw = match[7] ?? ''
  const microsPart = fracRaw.length > 0 ? BigInt(fracRaw.padEnd(6, '0').slice(0, 6)) : 0n
  const epochMicros = BigInt(baseMs) * 1_000n + microsPart

  // Floor-divide to whole milliseconds so subMsMicros is strictly in 0..999.
  const wholeMsBig = epochMicros >= 0n ? epochMicros / 1_000n : (epochMicros - 999n) / 1_000n
  const wholeMs = Number(wholeMsBig)
  if (!Number.isSafeInteger(wholeMs)) {
    return undefined
  }
  const subMsMicros = epochMicros - wholeMsBig * 1_000n
  const isoUtcMillis = new Date(wholeMs).toISOString()
  const isoUtc =
    subMsMicros === 0n
      ? isoUtcMillis
      : `${isoUtcMillis.slice(0, -1)}${subMsMicros.toString().padStart(3, '0')}Z`

  return Object.freeze({
    isoUtc,
    isoUtcMillis,
    epochMicros,
  })
}

/**
 * Normalizes a Home Assistant RFC 3339 / ISO-8601 timestamp (including
 * `+00:00` offsets and microsecond fractions) into a canonical `Z`-suffixed
 * UTC ISO-8601 string compatible with `@secure-home/contracts` `z.iso.datetime()`
 * while preserving full microsecond precision whenever non-zero.
 * Rejects naive timestamps without an explicit timezone designator.
 */
export function normalizeHaTimestampToUtcIso(raw: string): string | undefined {
  return parseIsoUtcMicros(raw)?.isoUtc
}

const HaUtcTimestampSchema = z.string().transform((raw, ctx) => {
  const normalized = normalizeHaTimestampToUtcIso(raw)
  if (normalized === undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'expected ISO-8601 timestamp with explicit UTC or offset timezone',
    })
    return z.NEVER
  }
  return normalized
})

export const HaEntityIdSchema = z
  .string()
  .regex(/^[a-z0-9_]+\.[a-z0-9_]+$/, 'expected Home Assistant entity_id in domain.object_id form')

export const HaEntityStateSchema = z.object({
  entity_id: HaEntityIdSchema,
  state: z.string(),
  attributes: z.record(z.string(), z.unknown()).default({}),
  last_changed: HaUtcTimestampSchema,
  last_updated: HaUtcTimestampSchema,
  last_reported: HaUtcTimestampSchema.nullable().optional(),
})

export type HaEntityState = Readonly<{
  entity_id: string
  state: string
  attributes: Readonly<Record<string, unknown>>
  last_changed: string
  last_updated: string
  last_reported?: string
}>

export const HaResultErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string(),
})

export type HaResultError = Readonly<z.infer<typeof HaResultErrorSchema>>

const HaAuthRequiredFrameSchema = z.object({
  type: z.literal('auth_required'),
  ha_version: z.string().optional(),
})

const HaAuthOkFrameSchema = z.object({
  type: z.literal('auth_ok'),
  ha_version: z.string().optional(),
})

const HaAuthInvalidFrameSchema = z.object({
  type: z.literal('auth_invalid'),
  message: z.string().optional(),
})

const HaPongFrameSchema = z.object({
  id: z.number().int().positive(),
  type: z.literal('pong'),
})

const HaResultSuccessFrameSchema = z.object({
  id: z.number().int().positive(),
  type: z.literal('result'),
  success: z.literal(true),
  result: z.unknown().optional(),
})

const HaResultFailureFrameSchema = z.object({
  id: z.number().int().positive(),
  type: z.literal('result'),
  success: z.literal(false),
  error: HaResultErrorSchema.optional(),
})

const HaStateChangedEventDataSchema = z
  .object({
    entity_id: HaEntityIdSchema,
    old_state: HaEntityStateSchema.nullable().optional(),
    new_state: HaEntityStateSchema.nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.new_state !== null && data.new_state.entity_id !== data.entity_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['new_state', 'entity_id'],
        message: 'new_state.entity_id must match event data.entity_id',
      })
    }
    if (
      data.old_state !== undefined &&
      data.old_state !== null &&
      data.old_state.entity_id !== data.entity_id
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['old_state', 'entity_id'],
        message: 'old_state.entity_id must match event data.entity_id',
      })
    }
  })

const HaStateChangedEventFrameSchema = z.object({
  id: z.number().int().positive(),
  type: z.literal('event'),
  event: z.object({
    event_type: z.literal('state_changed'),
    time_fired: HaUtcTimestampSchema,
    origin: z.string().optional(),
    data: HaStateChangedEventDataSchema,
  }),
})

export type HaAuthRequiredFrame = z.infer<typeof HaAuthRequiredFrameSchema>
export type HaAuthOkFrame = z.infer<typeof HaAuthOkFrameSchema>
export type HaAuthInvalidFrame = z.infer<typeof HaAuthInvalidFrameSchema>
export type HaPongFrame = z.infer<typeof HaPongFrameSchema>
export type HaResultSuccessFrame = z.infer<typeof HaResultSuccessFrameSchema>
export type HaResultFailureFrame = z.infer<typeof HaResultFailureFrameSchema>
export interface HaStateChangedEventFrame {
  readonly id: number
  readonly type: 'event'
  readonly event: {
    readonly event_type: 'state_changed'
    readonly time_fired: string
    readonly origin?: string
    readonly data: {
      readonly entity_id: string
      readonly old_state?: HaEntityState | null
      readonly new_state: HaEntityState | null
    }
  }
}

export type HaInboundFrame =
  | HaAuthRequiredFrame
  | HaAuthOkFrame
  | HaAuthInvalidFrame
  | HaPongFrame
  | HaResultSuccessFrame
  | HaResultFailureFrame
  | HaStateChangedEventFrame
  | { readonly type: 'ignored_event'; readonly id: number }

export class HaProtocolParseError extends Error {
  public constructor(detail: string) {
    super(`Invalid Home Assistant inbound frame: ${detail}`)
    this.name = 'HaProtocolParseError'
  }
}

export function parseHaInboundFrame(rawJson: string): HaInboundFrame {
  let raw: unknown
  try {
    raw = JSON.parse(rawJson)
  } catch {
    throw new HaProtocolParseError('frame payload is not valid JSON')
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new HaProtocolParseError('frame payload must be a JSON object')
  }

  const record = raw as Record<string, unknown>
  const frameType = record['type']

  switch (frameType) {
    case 'auth_required':
      return parseSchemaOrThrow(HaAuthRequiredFrameSchema, raw, 'auth_required')
    case 'auth_ok':
      return parseSchemaOrThrow(HaAuthOkFrameSchema, raw, 'auth_ok')
    case 'auth_invalid':
      return parseSchemaOrThrow(HaAuthInvalidFrameSchema, raw, 'auth_invalid')
    case 'pong':
      return parseSchemaOrThrow(HaPongFrameSchema, raw, 'pong')
    case 'result': {
      if (record['success'] === true) {
        return parseSchemaOrThrow(HaResultSuccessFrameSchema, raw, 'result(success)')
      }
      if (record['success'] === false) {
        return parseSchemaOrThrow(HaResultFailureFrameSchema, raw, 'result(failure)')
      }
      throw new HaProtocolParseError('result frame is missing boolean success flag')
    }
    case 'event': {
      const eventObj = record['event']
      if (
        typeof eventObj === 'object' &&
        eventObj !== null &&
        !Array.isArray(eventObj) &&
        typeof (eventObj as Record<string, unknown>)['event_type'] === 'string' &&
        (eventObj as Record<string, unknown>)['event_type'] !== 'state_changed'
      ) {
        const id = record['id']
        if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
          return {
            type: 'ignored_event',
            id,
          }
        }
      }
      const parsedEvent = parseSchemaOrThrow(
        HaStateChangedEventFrameSchema,
        raw,
        'event(state_changed)',
      )
      return {
        id: parsedEvent.id,
        type: 'event',
        event: {
          event_type: 'state_changed',
          time_fired: parsedEvent.event.time_fired,
          ...(parsedEvent.event.origin !== undefined ? { origin: parsedEvent.event.origin } : {}),
          data: {
            entity_id: parsedEvent.event.data.entity_id,
            ...(parsedEvent.event.data.old_state !== undefined
              ? {
                  old_state:
                    parsedEvent.event.data.old_state === null
                      ? null
                      : freezeEntityState(parsedEvent.event.data.old_state),
                }
              : {}),
            new_state:
              parsedEvent.event.data.new_state === null
                ? null
                : freezeEntityState(parsedEvent.event.data.new_state),
          },
        },
      }
    }
    default:
      throw new HaProtocolParseError('unsupported inbound frame type')
  }
}

function parseSchemaOrThrow<TSchema extends z.ZodType>(
  schema: TSchema,
  raw: unknown,
  label: string,
): z.infer<TSchema> {
  const result = schema.safeParse(raw)
  if (!result.success) {
    // Emit only the fixed schema label — never echo arbitrary server-supplied
    // property keys or raw payload values into error messages or logs.
    throw new HaProtocolParseError(`${label} schema validation failed`)
  }
  return result.data
}

function freezeEntityState(parsed: z.infer<typeof HaEntityStateSchema>): HaEntityState {
  const attributesCopy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(parsed.attributes)) {
    Object.defineProperty(attributesCopy, key, {
      value,
      enumerable: true,
      writable: false,
      configurable: false,
    })
  }
  return Object.freeze({
    entity_id: parsed.entity_id,
    state: parsed.state,
    attributes: Object.freeze(attributesCopy),
    last_changed: parsed.last_changed,
    last_updated: parsed.last_updated,
    ...(parsed.last_reported !== undefined && parsed.last_reported !== null
      ? { last_reported: parsed.last_reported }
      : {}),
  })
}

export function parseHaStatesResult(result: unknown): readonly HaEntityState[] {
  const parsed = parseSchemaOrThrow(z.array(HaEntityStateSchema), result, 'get_states result')
  return Object.freeze(parsed.map(freezeEntityState))
}

// ---------------------------------------------------------------------------
// Non-admin-safe Registry schemas (`list_for_display`, `device_registry/list`,
// `area_registry/list`)
// ---------------------------------------------------------------------------

/**
 * Compact wire format returned by Home Assistant Core's non-admin-safe
 * `config/entity_registry/list_for_display` command.
 */
const CompactEntityDisplayRecordSchema = z.object({
  ei: HaEntityIdSchema,
  di: z.string().min(1).nullable().optional(),
  ai: z.string().min(1).nullable().optional(),
  en: z.string().nullable().optional(),
  pl: z.string().nullable().optional(),
  ec: z.number().int().nonnegative().nullable().optional(),
  ha: z.boolean().optional(),
  hb: z.boolean().optional(),
  lb: z.array(z.string()).optional(),
})

const ExpandedEntityDisplayRecordSchema = z.object({
  entity_id: HaEntityIdSchema,
  device_id: z.string().min(1).nullable().optional(),
  area_id: z.string().min(1).nullable().optional(),
  name: z.string().nullable().optional(),
  platform: z.string().nullable().optional(),
  entity_category: z.string().nullable().optional(),
  hidden: z.boolean().optional(),
  hidden_by: z.string().nullable().optional(),
  labels: z.array(z.string()).optional(),
})

const HaEntityRegistryDisplayResponseSchema = z.object({
  entity_categories: z.record(z.string(), z.string()).optional(),
  entities: z.array(z.union([CompactEntityDisplayRecordSchema, ExpandedEntityDisplayRecordSchema])),
})

export interface HaEntityRegistryDisplayEntry {
  readonly entityId: string
  readonly deviceId?: string
  readonly areaId?: string
  readonly name?: string
  readonly platform?: string
  readonly entityCategory?: string
  readonly hidden: boolean
  readonly labels: readonly string[]
}

export function parseHaEntityRegistryDisplayResult(
  result: unknown,
): readonly HaEntityRegistryDisplayEntry[] {
  const parsed = parseSchemaOrThrow(
    HaEntityRegistryDisplayResponseSchema,
    result,
    'config/entity_registry/list_for_display result',
  )
  const categories = parsed.entity_categories ?? {}

  return Object.freeze(
    parsed.entities.map((item) => {
      if ('ei' in item) {
        const categoryName =
          item.ec !== undefined && item.ec !== null ? categories[String(item.ec)] : undefined
        return Object.freeze({
          entityId: item.ei,
          ...(item.di !== undefined && item.di !== null ? { deviceId: item.di } : {}),
          ...(item.ai !== undefined && item.ai !== null ? { areaId: item.ai } : {}),
          ...(item.en !== undefined && item.en !== null ? { name: item.en } : {}),
          ...(item.pl !== undefined && item.pl !== null ? { platform: item.pl } : {}),
          ...(categoryName !== undefined ? { entityCategory: categoryName } : {}),
          hidden: item.hb === true,
          labels: Object.freeze([...(item.lb ?? [])]),
        })
      }

      return Object.freeze({
        entityId: item.entity_id,
        ...(item.device_id !== undefined && item.device_id !== null
          ? { deviceId: item.device_id }
          : {}),
        ...(item.area_id !== undefined && item.area_id !== null ? { areaId: item.area_id } : {}),
        ...(item.name !== undefined && item.name !== null ? { name: item.name } : {}),
        ...(item.platform !== undefined && item.platform !== null
          ? { platform: item.platform }
          : {}),
        ...(item.entity_category !== undefined && item.entity_category !== null
          ? { entityCategory: item.entity_category }
          : {}),
        hidden: item.hidden === true || (item.hidden_by !== undefined && item.hidden_by !== null),
        labels: Object.freeze([...(item.labels ?? [])]),
      })
    }),
  )
}

const HaDeviceRegistryRecordSchema = z.object({
  id: z.string().min(1),
  area_id: z.string().min(1).nullable().optional(),
  name: z.string().nullable().optional(),
  name_by_user: z.string().nullable().optional(),
  manufacturer: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  sw_version: z.string().nullable().optional(),
  hw_version: z.string().nullable().optional(),
  disabled_by: z.string().nullable().optional(),
  via_device_id: z.string().min(1).nullable().optional(),
  labels: z.array(z.string()).optional(),
})

export interface HaDeviceRegistryEntry {
  readonly id: string
  readonly areaId?: string
  readonly name?: string
  readonly nameByUser?: string
  readonly manufacturer?: string
  readonly model?: string
  readonly swVersion?: string
  readonly hwVersion?: string
  readonly disabledBy?: string
  readonly viaDeviceId?: string
  readonly labels: readonly string[]
}

export function parseHaDeviceRegistryResult(result: unknown): readonly HaDeviceRegistryEntry[] {
  const parsed = parseSchemaOrThrow(
    z.array(HaDeviceRegistryRecordSchema),
    result,
    'config/device_registry/list result',
  )
  return Object.freeze(
    parsed.map((item) =>
      Object.freeze({
        id: item.id,
        ...(item.area_id !== undefined && item.area_id !== null ? { areaId: item.area_id } : {}),
        ...(item.name !== undefined && item.name !== null ? { name: item.name } : {}),
        ...(item.name_by_user !== undefined && item.name_by_user !== null
          ? { nameByUser: item.name_by_user }
          : {}),
        ...(item.manufacturer !== undefined && item.manufacturer !== null
          ? { manufacturer: item.manufacturer }
          : {}),
        ...(item.model !== undefined && item.model !== null ? { model: item.model } : {}),
        ...(item.sw_version !== undefined && item.sw_version !== null
          ? { swVersion: item.sw_version }
          : {}),
        ...(item.hw_version !== undefined && item.hw_version !== null
          ? { hwVersion: item.hw_version }
          : {}),
        ...(item.disabled_by !== undefined && item.disabled_by !== null
          ? { disabledBy: item.disabled_by }
          : {}),
        ...(item.via_device_id !== undefined && item.via_device_id !== null
          ? { viaDeviceId: item.via_device_id }
          : {}),
        labels: Object.freeze([...(item.labels ?? [])]),
      }),
    ),
  )
}

const HaAreaRegistryRecordSchema = z.object({
  area_id: z.string().min(1),
  name: z.string().min(1),
  floor_id: z.string().min(1).nullable().optional(),
  icon: z.string().nullable().optional(),
  aliases: z.array(z.string()).optional(),
  labels: z.array(z.string()).optional(),
})

export interface HaAreaRegistryEntry {
  readonly areaId: string
  readonly name: string
  readonly floorId?: string
  readonly icon?: string
  readonly aliases: readonly string[]
  readonly labels: readonly string[]
}

export function parseHaAreaRegistryResult(result: unknown): readonly HaAreaRegistryEntry[] {
  const parsed = parseSchemaOrThrow(
    z.array(HaAreaRegistryRecordSchema),
    result,
    'config/area_registry/list result',
  )
  return Object.freeze(
    parsed.map((item) =>
      Object.freeze({
        areaId: item.area_id,
        name: item.name,
        ...(item.floor_id !== undefined && item.floor_id !== null
          ? { floorId: item.floor_id }
          : {}),
        ...(item.icon !== undefined && item.icon !== null ? { icon: item.icon } : {}),
        aliases: Object.freeze([...(item.aliases ?? [])]),
        labels: Object.freeze([...(item.labels ?? [])]),
      }),
    ),
  )
}
