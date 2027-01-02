/**
 * Offline/loopback Assist-shaped HTTP bridge (`VoiceAssistBridge` + loopback
 * HTTP server `POST /v1/assist/conversation`) exercising the governed
 * `HomeStatusAgent` -> `@secure-home/agent-sdk` -> control-plane HTTP path and
 * Wyoming TCP TTS client framing.
 *
 * Evidence boundary:
 * - Exercises real loopback HTTP and real Wyoming JSONL TCP protocol framing.
 * - Does NOT exercise an actual Home Assistant `ConversationEntity` integration
 *   (tracked separately in Track 5), neural Piper TTS synthesis, or physical
 *   Home Assistant Voice PE hardware acceptance.
 *
 * Architectural & security invariants:
 * - Lives in `@secure-home/web` (Workspace Layer 99 -> Layers 5 & 4 ONLY) with
 *   ZERO `@secure-home/control-plane`, Home Assistant, or OpenFGA coupling.
 * - Enforces spoofing checks, Bearer extraction, and `sessionResolver` at the
 *   HTTP boundary BEFORE buffering untrusted request bodies or calling
 *   `JSON.parse()`.
 * - Wake word, microphone, satellite ID, area hint, and spoken utterance NEVER
 *   grant identity, authentication, or authorization.
 */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { type Socket } from 'node:net'
import {
  computeExecutionProfileDigest,
  containsRawSubstrateEntityId,
  createHomeStatusAgent,
  loadHomeStatusExecutionProfileV1_1,
  MAX_HOME_STATUS_QUESTION_LENGTH,
  renderSpokenHomeStatusResponse,
  type HomeStatusAgentResult,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusSolarMeterCatalogEntry,
  type TrustedAgentRunContext,
} from '@secure-home/agent-home-status'
import {
  createFetchAgentSdkTransport,
  createHouseholdAgentSdk,
  type AgentSdkTransport,
} from '@secure-home/agent-sdk'

import { type WyomingAudioFormat, type WyomingPiperClient } from './wyoming-piper.js'

const MAX_ASSIST_BODY_BYTES = 16_384
const SAFE_CORRELATION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/
const SAFE_LANGUAGE_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const NON_PRINTABLE_ASCII_RE = /[^\x20-\x7e]/
const INVALID_BEARER_VALUE_CHAR_RE = /[ ,]/

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const ALLOWED_ASSIST_REQUEST_KEYS: ReadonlySet<string> = new Set([
  'conversationId',
  'utterance',
  'language',
  'satelliteId',
  'wakeWord',
  'areaHint',
])

/**
 * Exact lowercased header names & prefixes forbidden from untrusted Assist
 * callers — aligned with B3 spoofing guard so forged edge/identity headers
 * fail closed immediately (even alongside a valid Bearer credential).
 */
const SPOOFED_IDENTITY_HEADER_SET: ReadonlySet<string> = new Set([
  'remote-email',
  'remote-groups',
  'remote-name',
  'remote-user',
  'x-acting-as',
  'x-actor-id',
  'x-actor-sub',
  'x-agent-id',
  'x-agent-profile-id',
  'x-delegated-actor',
  'x-forwarded-access-token',
  'x-forwarded-email',
  'x-forwarded-groups',
  'x-forwarded-id-token',
  'x-forwarded-preferred-username',
  'x-forwarded-role',
  'x-forwarded-roles',
  'x-forwarded-user',
  'x-identity-envelope',
  'x-internal-identity',
  'x-remote-user',
  'x-run-id',
  'x-user',
  'x-user-id',
  'x-user-role',
])

const SPOOFED_IDENTITY_HEADER_PREFIXES: readonly string[] = Object.freeze([
  'x-auth-request-',
  'x-authenticated-',
  'x-platform-edge-',
  'x-principal-',
  'x-actor-',
  'x-secure-home-',
])

const SAFE_UNAUTHENTICATED_SPOKEN_TEXT =
  'I cannot check that because your identity could not be verified.'
const SAFE_INVALID_REQUEST_SPOKEN_TEXT = 'I could not understand that voice request.'

export type AssistHeaderMap = Readonly<Record<string, string | readonly string[] | undefined>>

export interface AssistConversationRequest {
  readonly conversationId: string
  readonly utterance: string
  readonly language: string
  readonly satelliteId?: string
  readonly wakeWord?: string
  readonly areaHint?: string
}

export type VoiceCallerSessionFailureReason =
  | 'missing_credential'
  | 'malformed_credential'
  | 'invalid_credential'
  | 'expired_credential'
  | 'spoofed_identity_header'
  | 'unverified_voice_session'

export type VoiceCallerSessionResolution =
  | {
      readonly authenticated: true
      readonly delegatedActorSub: TrustedAgentRunContext['delegatedActorSub']
      readonly controlPlaneBearerToken: string
      readonly runId?: string
      readonly callerLabel?: string
    }
  | {
      readonly authenticated: false
      readonly reasonCode: VoiceCallerSessionFailureReason
    }

/**
 * Cryptographic/session caller identity resolver for the Assist boundary.
 *
 * Intentionally receives ONLY the extracted Bearer credential and correlation
 * identifiers — NEVER `wakeWord`, `satelliteId`, `areaHint`, or `utterance`.
 */
export type VoiceCallerSessionResolver = (input: {
  readonly bearerCredential: string
  readonly correlationId: string
  readonly requestId: string
}) => Promise<VoiceCallerSessionResolution> | VoiceCallerSessionResolution

export interface AssistTtsSummary {
  readonly status: 'synthesized' | 'unavailable' | 'skipped'
  readonly protocol: 'wyoming-piper'
  readonly audioBytes: number
  readonly chunkCount: number
  readonly format?: WyomingAudioFormat
  readonly audioSha256?: string
}

export interface AssistConversationResponse {
  readonly conversationId: string
  readonly correlationId: string
  readonly requestId: string
  readonly authenticated: boolean
  readonly outcomeKind: HomeStatusAgentResult['kind'] | 'invalid_request'
  readonly confirmedClosed: boolean
  readonly spokenText: string
  readonly reasonCode?: string
  readonly controlPlaneStatus?: number
  readonly unavailableDependency?: string
  readonly runId?: string
  readonly profileName?: string
  readonly profileVersion?: string
  readonly profileDigest?: string
  readonly resolvedDoor?: {
    readonly doorId: string
    readonly displayName: string
  }
  readonly candidateDoors?: readonly {
    readonly doorId: string
    readonly displayName: string
  }[]
  readonly warnings: readonly {
    readonly code: string
    readonly message: string
    readonly dependency?: string
  }[]
  readonly tts: AssistTtsSummary
}

export interface VoiceAssistAuditEvent {
  readonly eventType:
    | 'voice_assist.authn.failed'
    | 'voice_assist.request.rejected'
    | 'voice_assist.conversation.completed'
  readonly occurredAt: string
  readonly conversationId: string
  readonly correlationId: string
  readonly requestId: string
  readonly authenticated: boolean
  readonly httpStatus: number
  readonly outcomeKind: string
  readonly reasonCode?: string
  readonly spoofedHeaderNames?: readonly string[]
  readonly satelliteId?: string
  readonly wakeWord?: string
  readonly areaHint?: string
  readonly principalSub?: string
  readonly delegatedActorSub?: string
  readonly runId?: string
  readonly profileName?: string
  readonly profileVersion?: string
  readonly profileDigest?: string
  readonly ttsStatus: 'synthesized' | 'unavailable' | 'skipped'
  readonly ttsAudioBytes: number
}

export interface VoiceAssistBridgeOptions {
  readonly controlPlaneBaseUrl: string
  readonly doorCatalog:
    readonly HomeStatusDoorCatalogEntry[] | (() => readonly HomeStatusDoorCatalogEntry[])
  readonly solarMeterCatalog?:
    | readonly HomeStatusSolarMeterCatalogEntry[]
    | (() => readonly HomeStatusSolarMeterCatalogEntry[])
  readonly sessionResolver: VoiceCallerSessionResolver
  /**
   * Optional Wyoming Piper TCP client. Omit (`undefined`) in native Home
   * Assistant `ConversationEntity` mode where HA's `assist_pipeline` already
   * executes single-pass Wyoming Whisper STT before and Wyoming Piper TTS
   * after `SecureHomeConversationEntity`, preventing duplicate synthesis.
   */
  readonly piperClient?: WyomingPiperClient
  readonly transport?: AgentSdkTransport
  readonly defaultTimeoutMs?: number
  readonly clock?: () => Date
  readonly idGenerator?: (kind: 'run' | 'corr' | 'req', sequence: number) => string
  readonly onAuditEvent?: (event: VoiceAssistAuditEvent) => void
}

export interface HandleAssistConversationInput {
  readonly headers: AssistHeaderMap
  readonly body: unknown
}

export interface HandleAssistConversationResult {
  readonly status: number
  readonly body: AssistConversationResponse
}

export type VoiceAssistAuthPreflightSuccess = {
  readonly ok: true
  readonly seq: number
  readonly correlationId: string
  readonly requestId: string
  readonly inboundCredential: string
  readonly session: Extract<VoiceCallerSessionResolution, { readonly authenticated: true }>
}

export type VoiceAssistAuthPreflightFailure = {
  readonly ok: false
  readonly status: 401
  readonly body: AssistConversationResponse
}

export type VoiceAssistAuthPreflightResult =
  VoiceAssistAuthPreflightSuccess | VoiceAssistAuthPreflightFailure

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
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

function isSpoofedHeaderName(name: string): boolean {
  const lower = name.trim().toLowerCase()
  if (SPOOFED_IDENTITY_HEADER_SET.has(lower)) {
    return true
  }
  return SPOOFED_IDENTITY_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))
}

export function detectAssistSpoofedHeaders(headers: AssistHeaderMap): readonly string[] {
  const found = new Set<string>()
  for (const [rawName, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined) {
      continue
    }
    const lower = rawName.trim().toLowerCase()
    if (isSpoofedHeaderName(lower)) {
      found.add(lower)
    }
  }
  return Object.freeze([...found].sort())
}

function readSingleHeaderValue(headers: AssistHeaderMap, targetLower: string): string | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name.trim().toLowerCase() !== targetLower) {
      continue
    }
    if (typeof value === 'string') {
      return value.trim()
    }
    if (Array.isArray(value) && typeof value[0] === 'string') {
      return value[0].trim()
    }
  }
  return undefined
}

type AssistBearerExtract =
  | { readonly ok: true; readonly credential: string }
  | { readonly ok: false; readonly reasonCode: 'missing_credential' | 'malformed_credential' }

function extractAssistBearerCredential(headers: AssistHeaderMap): AssistBearerExtract {
  const values: string[] = []
  let sawEmptyArray = false

  for (const [rawName, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined || rawName.trim().toLowerCase() !== 'authorization') {
      continue
    }
    if (typeof rawValue === 'string') {
      values.push(rawValue)
    } else if (Array.isArray(rawValue)) {
      if (rawValue.length === 0) {
        sawEmptyArray = true
      } else {
        for (const item of rawValue) {
          values.push(String(item))
        }
      }
    }
  }

  if (values.length === 0) {
    return Object.freeze({
      ok: false as const,
      reasonCode: sawEmptyArray
        ? ('malformed_credential' as const)
        : ('missing_credential' as const),
    })
  }
  if (values.length > 1) {
    return Object.freeze({ ok: false as const, reasonCode: 'malformed_credential' as const })
  }

  const single = values[0]
  if (single === undefined || NON_PRINTABLE_ASCII_RE.test(single)) {
    return Object.freeze({ ok: false as const, reasonCode: 'malformed_credential' as const })
  }
  const trimmed = single.trim()
  const firstSpace = trimmed.indexOf(' ')
  if (firstSpace <= 0) {
    return Object.freeze({ ok: false as const, reasonCode: 'malformed_credential' as const })
  }
  const scheme = trimmed.slice(0, firstSpace)
  if (scheme.toLowerCase() !== 'bearer') {
    return Object.freeze({ ok: false as const, reasonCode: 'malformed_credential' as const })
  }
  const credential = trimmed.slice(firstSpace + 1).trimStart()
  if (credential.length === 0 || INVALID_BEARER_VALUE_CHAR_RE.test(credential)) {
    return Object.freeze({ ok: false as const, reasonCode: 'malformed_credential' as const })
  }
  return Object.freeze({ ok: true as const, credential })
}

function parseOptionalSafeMetadataString(
  raw: unknown,
  maxLen: number,
): { readonly ok: true; readonly value?: string } | { readonly ok: false } {
  if (raw === undefined) {
    return { ok: true }
  }
  if (typeof raw !== 'string') {
    return { ok: false }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > maxLen || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false }
  }
  return { ok: true, value: trimmed }
}

type AssistRequestValidation =
  | { readonly ok: true; readonly value: AssistConversationRequest }
  | { readonly ok: false; readonly conversationId: string }

function validateAssistConversationRequest(raw: unknown): AssistRequestValidation {
  if (!isPlainRecord(raw) || hasForbiddenPrototypeKey(raw)) {
    return { ok: false, conversationId: 'unknown' }
  }

  const rawConv = raw['conversationId']
  const safeConversationId =
    typeof rawConv === 'string' && SAFE_CORRELATION_ID_RE.test(rawConv.trim())
      ? rawConv.trim()
      : 'unknown'

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ASSIST_REQUEST_KEYS.has(key)) {
      return { ok: false, conversationId: safeConversationId }
    }
  }

  if (safeConversationId === 'unknown') {
    return { ok: false, conversationId: 'unknown' }
  }

  const rawUtterance = raw['utterance']
  if (
    typeof rawUtterance !== 'string' ||
    rawUtterance.trim().length === 0 ||
    rawUtterance.trim().length > MAX_HOME_STATUS_QUESTION_LENGTH ||
    CONTROL_CHAR_RE.test(rawUtterance)
  ) {
    return { ok: false, conversationId: safeConversationId }
  }

  const rawLanguage = raw['language']
  if (typeof rawLanguage !== 'string' || !SAFE_LANGUAGE_RE.test(rawLanguage.trim())) {
    return { ok: false, conversationId: safeConversationId }
  }

  const satellite = parseOptionalSafeMetadataString(raw['satelliteId'], 128)
  const wakeWord = parseOptionalSafeMetadataString(raw['wakeWord'], 64)
  const areaHint = parseOptionalSafeMetadataString(raw['areaHint'], 128)
  if (!satellite.ok || !wakeWord.ok || !areaHint.ok) {
    return { ok: false, conversationId: safeConversationId }
  }

  return {
    ok: true,
    value: Object.freeze({
      conversationId: safeConversationId,
      utterance: rawUtterance.trim(),
      language: rawLanguage.trim(),
      ...(satellite.value !== undefined ? { satelliteId: satellite.value } : {}),
      ...(wakeWord.value !== undefined ? { wakeWord: wakeWord.value } : {}),
      ...(areaHint.value !== undefined ? { areaHint: areaHint.value } : {}),
    }),
  }
}

function buildHeaderMapFromRawHeaders(rawHeaders: readonly string[]): AssistHeaderMap {
  const grouped = new Map<string, string[]>()
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const rawName = rawHeaders[i]
    const rawValue = rawHeaders[i + 1]
    if (rawName === undefined || rawValue === undefined) {
      continue
    }
    const lower = rawName.trim().toLowerCase()
    const existing = grouped.get(lower)
    if (existing === undefined) {
      grouped.set(lower, [rawValue])
    } else {
      existing.push(rawValue)
    }
  }

  const result = Object.create(null) as Record<string, string | readonly string[]>
  for (const [name, list] of grouped.entries()) {
    const value: string | readonly string[] =
      list.length === 1 && list[0] !== undefined ? list[0] : Object.freeze([...list])
    Object.defineProperty(result, name, {
      value,
      enumerable: true,
      writable: false,
      configurable: false,
    })
  }
  return Object.freeze(result)
}

const SKIPPED_TTS_SUMMARY: AssistTtsSummary = Object.freeze({
  status: 'skipped' as const,
  protocol: 'wyoming-piper' as const,
  audioBytes: 0,
  chunkCount: 0,
})

function sanitizeSpokenText(text: string, secretsToScrub: readonly string[] = []): string {
  if (containsRawSubstrateEntityId(text)) {
    return 'I cannot safely speak that response.'
  }
  for (const secret of secretsToScrub) {
    if (secret.length > 0 && text.includes(secret)) {
      return 'I cannot safely speak that response.'
    }
  }
  return text
}

/**
 * Assist-shaped loopback HTTP conversation bridge translating voice utterances
 * into governed `HomeStatusAgent` (`v1.1.0`) -> `@secure-home/agent-sdk`
 * control-plane requests and Wyoming TCP TTS requests (offline loopback harness;
 * NOT a Home Assistant `ConversationEntity` custom component).
 */
export class VoiceAssistBridge {
  readonly #controlPlaneBaseUrl: string
  readonly #getDoorCatalog: () => readonly HomeStatusDoorCatalogEntry[]
  readonly #getSolarMeterCatalog: () => readonly HomeStatusSolarMeterCatalogEntry[]
  readonly #sessionResolver: VoiceCallerSessionResolver
  readonly #piperClient: WyomingPiperClient | undefined
  readonly #transport: AgentSdkTransport
  readonly #defaultTimeoutMs: number | undefined
  readonly #clock: () => Date
  readonly #idGenerator: (kind: 'run' | 'corr' | 'req', sequence: number) => string
  readonly #onAuditEvent: ((event: VoiceAssistAuditEvent) => void) | undefined
  readonly #profile = loadHomeStatusExecutionProfileV1_1()
  readonly #profileDigest = computeExecutionProfileDigest(this.#profile)

  #sequence = 0

  public constructor(options: VoiceAssistBridgeOptions) {
    this.#controlPlaneBaseUrl = options.controlPlaneBaseUrl
    const doorCatalog = options.doorCatalog
    this.#getDoorCatalog = typeof doorCatalog === 'function' ? doorCatalog : () => doorCatalog
    const solar = options.solarMeterCatalog
    this.#getSolarMeterCatalog =
      solar === undefined ? () => [] : typeof solar === 'function' ? solar : () => solar
    this.#sessionResolver = options.sessionResolver
    this.#piperClient = options.piperClient
    this.#transport = options.transport ?? createFetchAgentSdkTransport()
    this.#defaultTimeoutMs = options.defaultTimeoutMs
    this.#clock = options.clock ?? (() => new Date())
    this.#idGenerator =
      options.idGenerator ??
      ((kind, seq) => `${kind}-voice-${String(seq).padStart(4, '0')}-${randomUUID().slice(0, 8)}`)
    this.#onAuditEvent = options.onAuditEvent
  }

  public get profileName(): string {
    return this.#profile.identity.name
  }

  public get profileVersion(): string {
    return this.#profile.identity.version
  }

  public get profileDigest(): string {
    return this.#profileDigest
  }

  /**
   * Executes caller authentication preflight strictly from HTTP headers
   * (spoofing guard -> single Bearer extraction -> `sessionResolver`) BEFORE
   * buffering or parsing untrusted request body bytes or invoking Piper TTS.
   */
  public async authenticateRequest(
    headers: AssistHeaderMap,
  ): Promise<VoiceAssistAuthPreflightResult> {
    this.#sequence += 1
    const seq = this.#sequence

    const headerCorr = readSingleHeaderValue(headers, 'x-correlation-id')
    const headerReq = readSingleHeaderValue(headers, 'x-request-id')
    const correlationId =
      headerCorr !== undefined && SAFE_CORRELATION_ID_RE.test(headerCorr)
        ? headerCorr
        : this.#nextSafeId('corr', seq)
    const requestId =
      headerReq !== undefined && SAFE_CORRELATION_ID_RE.test(headerReq)
        ? headerReq
        : this.#nextSafeId('req', seq)

    // 1. Reject client-supplied spoofed identity headers fail-closed BEFORE any
    //    body buffering/parsing, session lookup, TTS call, or control-plane call.
    const spoofedHeaders = detectAssistSpoofedHeaders(headers)
    if (spoofedHeaders.length > 0) {
      this.#emitAudit({
        eventType: 'voice_assist.authn.failed',
        occurredAt: this.#clock().toISOString(),
        conversationId: 'unknown',
        correlationId,
        requestId,
        authenticated: false,
        httpStatus: 401,
        outcomeKind: 'unauthorized',
        reasonCode: 'spoofed_identity_header',
        spoofedHeaderNames: spoofedHeaders,
        ttsStatus: SKIPPED_TTS_SUMMARY.status,
        ttsAudioBytes: 0,
      })
      return Object.freeze({
        ok: false as const,
        status: 401 as const,
        body: Object.freeze({
          conversationId: 'unknown',
          correlationId,
          requestId,
          authenticated: false,
          outcomeKind: 'unauthorized' as const,
          confirmedClosed: false,
          spokenText: SAFE_UNAUTHENTICATED_SPOKEN_TEXT,
          reasonCode: 'spoofed_identity_header',
          warnings: Object.freeze([]),
          tts: SKIPPED_TTS_SUMMARY,
        }),
      })
    }

    // 2. Enforce strict Bearer authentication BEFORE body reading/parsing or TTS —
    //    wake word, satelliteId, areaHint, and spoken utterance NEVER grant
    //    identity or authority, and unauthenticated callers cannot trigger TTS.
    const extractedBearer = extractAssistBearerCredential(headers)
    if (!extractedBearer.ok) {
      this.#emitAudit({
        eventType: 'voice_assist.authn.failed',
        occurredAt: this.#clock().toISOString(),
        conversationId: 'unknown',
        correlationId,
        requestId,
        authenticated: false,
        httpStatus: 401,
        outcomeKind: 'unauthorized',
        reasonCode: extractedBearer.reasonCode,
        ttsStatus: SKIPPED_TTS_SUMMARY.status,
        ttsAudioBytes: 0,
      })
      return Object.freeze({
        ok: false as const,
        status: 401 as const,
        body: Object.freeze({
          conversationId: 'unknown',
          correlationId,
          requestId,
          authenticated: false,
          outcomeKind: 'unauthorized' as const,
          confirmedClosed: false,
          spokenText: SAFE_UNAUTHENTICATED_SPOKEN_TEXT,
          reasonCode: extractedBearer.reasonCode,
          warnings: Object.freeze([]),
          tts: SKIPPED_TTS_SUMMARY,
        }),
      })
    }

    // 3. Resolve verified caller session strictly from the Bearer credential
    //    BEFORE buffering or parsing the untrusted request body.
    let session: VoiceCallerSessionResolution
    try {
      session = await this.#sessionResolver({
        bearerCredential: extractedBearer.credential,
        correlationId,
        requestId,
      })
    } catch {
      session = Object.freeze({
        authenticated: false as const,
        reasonCode: 'unverified_voice_session' as const,
      })
    }

    if (!session.authenticated) {
      this.#emitAudit({
        eventType: 'voice_assist.authn.failed',
        occurredAt: this.#clock().toISOString(),
        conversationId: 'unknown',
        correlationId,
        requestId,
        authenticated: false,
        httpStatus: 401,
        outcomeKind: 'unauthorized',
        reasonCode: session.reasonCode,
        ttsStatus: SKIPPED_TTS_SUMMARY.status,
        ttsAudioBytes: 0,
      })
      return Object.freeze({
        ok: false as const,
        status: 401 as const,
        body: Object.freeze({
          conversationId: 'unknown',
          correlationId,
          requestId,
          authenticated: false,
          outcomeKind: 'unauthorized' as const,
          confirmedClosed: false,
          spokenText: SAFE_UNAUTHENTICATED_SPOKEN_TEXT,
          reasonCode: session.reasonCode,
          warnings: Object.freeze([]),
          tts: SKIPPED_TTS_SUMMARY,
        }),
      })
    }

    return Object.freeze({
      ok: true as const,
      seq,
      correlationId,
      requestId,
      inboundCredential: extractedBearer.credential,
      session,
    })
  }

  /**
   * Completes an already-authenticated Assist conversation turn: validates the
   * parsed request payload, runs `HomeStatusAgent` (`v1.1.0`) ->
   * `@secure-home/agent-sdk` -> control plane, scrubs credentials, and
   * optionally synthesizes concise spoken text via the configured Wyoming Piper
   * TCP client (returning `tts.status === 'skipped'` when `piperClient` is
   * omitted so HA's native Assist pipeline owns TTS without duplication).
   */
  public async completeAuthenticatedConversation(
    auth: VoiceAssistAuthPreflightSuccess,
    body: unknown,
  ): Promise<HandleAssistConversationResult> {
    const { seq, correlationId, requestId, inboundCredential, session } = auth

    // 4. Strictly validate the Assist request payload AFTER caller authentication.
    const parsedRequest = validateAssistConversationRequest(body)
    if (!parsedRequest.ok) {
      this.#emitAudit({
        eventType: 'voice_assist.request.rejected',
        occurredAt: this.#clock().toISOString(),
        conversationId: parsedRequest.conversationId,
        correlationId,
        requestId,
        authenticated: true,
        httpStatus: 400,
        outcomeKind: 'invalid_request',
        reasonCode: 'invalid_assist_request',
        delegatedActorSub: session.delegatedActorSub,
        ttsStatus: SKIPPED_TTS_SUMMARY.status,
        ttsAudioBytes: 0,
      })
      return Object.freeze({
        status: 400,
        body: Object.freeze({
          conversationId: parsedRequest.conversationId,
          correlationId,
          requestId,
          authenticated: true,
          outcomeKind: 'invalid_request' as const,
          confirmedClosed: false,
          spokenText: SAFE_INVALID_REQUEST_SPOKEN_TEXT,
          reasonCode: 'invalid_assist_request',
          warnings: Object.freeze([]),
          tts: SKIPPED_TTS_SUMMARY,
        }),
      })
    }

    const assistRequest = parsedRequest.value

    // 5. Invoke governed HomeStatusAgent (v1.1.0) -> @secure-home/agent-sdk ->
    //    real HTTP control-plane endpoint with strict per-request token isolation.
    const runId =
      session.runId !== undefined && SAFE_CORRELATION_ID_RE.test(session.runId)
        ? session.runId
        : this.#nextSafeId('run', seq)

    const requestBearer = session.controlPlaneBearerToken
    const sdk = createHouseholdAgentSdk({
      baseUrl: this.#controlPlaneBaseUrl,
      tokenProvider: () => requestBearer,
      transport: this.#transport,
      ...(this.#defaultTimeoutMs !== undefined ? { defaultTimeoutMs: this.#defaultTimeoutMs } : {}),
    })

    const solarMeters = this.#getSolarMeterCatalog()
    const agent = createHomeStatusAgent({
      sdk,
      doorCatalog: this.#getDoorCatalog(),
      ...(solarMeters.length > 0 ? { solarMeterCatalog: solarMeters } : {}),
    })

    const runContext: TrustedAgentRunContext = Object.freeze({
      runId,
      profile: this.#profile,
      profileDigest: this.#profileDigest,
      delegatedActorSub: session.delegatedActorSub,
      correlationId,
      requestId,
    })

    const agentResult = await agent.ask(assistRequest.utterance, runContext)

    // 6. Render concise, truth-preserving, leak-free spoken response (scrubbing
    //    BOTH inbound and forwarded bearer credentials) and synthesize via Wyoming TCP.
    const spokenText = sanitizeSpokenText(renderSpokenHomeStatusResponse(agentResult), [
      inboundCredential,
      requestBearer,
    ])
    const tts = await this.#synthesizeSafely(spokenText)

    const httpStatus = this.#mapResultHttpStatus(agentResult)
    const authenticatedAtControlPlane = !(
      agentResult.kind === 'unauthorized' && agentResult.status === 401
    )

    const warnings = Object.freeze(
      agentResult.warnings.map((warning) =>
        Object.freeze({
          code: warning.code,
          message: warning.message,
          ...(warning.dependency !== undefined ? { dependency: warning.dependency } : {}),
        }),
      ),
    )

    const responseBody: AssistConversationResponse = Object.freeze({
      conversationId: assistRequest.conversationId,
      correlationId: agentResult.evidence.correlationId,
      requestId: agentResult.evidence.requestId ?? requestId,
      authenticated: authenticatedAtControlPlane,
      outcomeKind: agentResult.kind,
      confirmedClosed: agentResult.confirmedClosed,
      spokenText,
      ...(agentResult.kind === 'unauthorized'
        ? { controlPlaneStatus: agentResult.status, reasonCode: agentResult.problemCode }
        : {}),
      ...(agentResult.kind === 'degraded'
        ? {
            ...(agentResult.status !== undefined ? { controlPlaneStatus: agentResult.status } : {}),
            ...(agentResult.unavailableDependency !== undefined
              ? { unavailableDependency: agentResult.unavailableDependency }
              : {}),
            ...(agentResult.problemCode !== undefined
              ? { reasonCode: agentResult.problemCode }
              : {}),
          }
        : {}),
      ...(agentResult.kind === 'refused_ungranted'
        ? { reasonCode: agentResult.refusalReason }
        : {}),
      runId: agentResult.evidence.runId,
      profileName: agentResult.evidence.profileName,
      profileVersion: agentResult.evidence.profileVersion,
      profileDigest: agentResult.evidence.profileDigest,
      ...(agentResult.resolvedDoor !== undefined
        ? {
            resolvedDoor: Object.freeze({
              doorId: agentResult.resolvedDoor.doorId,
              displayName: agentResult.resolvedDoor.displayName,
            }),
          }
        : {}),
      ...(agentResult.kind === 'clarification_needed' && agentResult.candidateDoors.length > 0
        ? {
            candidateDoors: Object.freeze(
              agentResult.candidateDoors.map((candidate) =>
                Object.freeze({
                  doorId: candidate.doorId,
                  displayName: candidate.displayName,
                }),
              ),
            ),
          }
        : {}),
      warnings,
      tts,
    })

    this.#emitAudit({
      eventType: authenticatedAtControlPlane
        ? 'voice_assist.conversation.completed'
        : 'voice_assist.authn.failed',
      occurredAt: this.#clock().toISOString(),
      conversationId: assistRequest.conversationId,
      correlationId: responseBody.correlationId,
      requestId: responseBody.requestId,
      authenticated: authenticatedAtControlPlane,
      httpStatus,
      outcomeKind: agentResult.kind,
      ...(responseBody.reasonCode !== undefined ? { reasonCode: responseBody.reasonCode } : {}),
      ...(assistRequest.satelliteId !== undefined
        ? { satelliteId: assistRequest.satelliteId }
        : {}),
      ...(assistRequest.wakeWord !== undefined ? { wakeWord: assistRequest.wakeWord } : {}),
      ...(assistRequest.areaHint !== undefined ? { areaHint: assistRequest.areaHint } : {}),
      principalSub: agentResult.evidence.principalSub,
      ...(agentResult.evidence.delegatedActorSub !== undefined
        ? { delegatedActorSub: agentResult.evidence.delegatedActorSub }
        : {}),
      runId: agentResult.evidence.runId,
      profileName: agentResult.evidence.profileName,
      profileVersion: agentResult.evidence.profileVersion,
      profileDigest: agentResult.evidence.profileDigest,
      ttsStatus: tts.status,
      ttsAudioBytes: tts.audioBytes,
    })

    return Object.freeze({
      status: httpStatus,
      body: responseBody,
    })
  }

  public async handleConversation(
    input: HandleAssistConversationInput,
  ): Promise<HandleAssistConversationResult> {
    const auth = await this.authenticateRequest(input.headers)
    if (!auth.ok) {
      return Object.freeze({
        status: auth.status,
        body: auth.body,
      })
    }
    return this.completeAuthenticatedConversation(auth, input.body)
  }

  #mapResultHttpStatus(result: HomeStatusAgentResult): number {
    if (result.kind === 'unauthorized') {
      return result.status
    }
    if (result.kind === 'profile_denied') {
      return 403
    }
    if (result.kind === 'degraded') {
      return result.status === 503 || result.degradedSource === 'transport_error' ? 503 : 502
    }
    return 200
  }

  async #synthesizeSafely(spokenText: string): Promise<AssistTtsSummary> {
    if (this.#piperClient === undefined) {
      return SKIPPED_TTS_SUMMARY
    }
    try {
      const synth = await this.#piperClient.synthesize(spokenText)
      return Object.freeze({
        status: 'synthesized' as const,
        protocol: 'wyoming-piper' as const,
        audioBytes: synth.audioBytes,
        chunkCount: synth.chunkCount,
        format: synth.format,
        audioSha256: synth.audioSha256,
      })
    } catch {
      return Object.freeze({
        status: 'unavailable' as const,
        protocol: 'wyoming-piper' as const,
        audioBytes: 0,
        chunkCount: 0,
      })
    }
  }

  #nextSafeId(kind: 'run' | 'corr' | 'req', sequence: number): string {
    const candidate = this.#idGenerator(kind, sequence)
    if (typeof candidate !== 'string' || !SAFE_CORRELATION_ID_RE.test(candidate)) {
      return `${kind}-voice-${String(sequence).padStart(4, '0')}`
    }
    return candidate
  }

  #emitAudit(event: VoiceAssistAuditEvent): void {
    try {
      this.#onAuditEvent?.(Object.freeze(event))
    } catch {
      // Never allow observer errors to disrupt safe spoken refusal handling.
    }
  }
}

export function createVoiceAssistBridge(options: VoiceAssistBridgeOptions): VoiceAssistBridge {
  return new VoiceAssistBridge(options)
}

export interface RunningVoiceAssistHttpServer {
  readonly url: string
  readonly conversationUrl: string
  readonly port: number
  readonly bridge: VoiceAssistBridge
  stop(): Promise<void>
}

function sendJsonResponse(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) {
    return
  }
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

/**
 * Starts the loopback HTTP server exposing `POST /v1/assist/conversation` on
 * `127.0.0.1:0` for offline/loopback voice vertical-slice testing.
 *
 * Security ordering: authenticates headers (`bridge.authenticateRequest`)
 * BEFORE reading/buffering any request body bytes or calling `JSON.parse()`.
 */
export async function startVoiceAssistHttpServer(
  options: VoiceAssistBridgeOptions,
): Promise<RunningVoiceAssistHttpServer> {
  const bridge = createVoiceAssistBridge(options)
  const activeSockets = new Set<Socket>()

  const closeWithJson = (
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    payload: unknown,
  ): void => {
    if (res.writableEnded || res.destroyed) {
      return
    }
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.setHeader('connection', 'close')
    res.end(JSON.stringify(payload), () => {
      if (!req.destroyed) {
        req.destroy()
      }
    })
  }

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.on('error', () => {
      if (!res.writableEnded && !res.destroyed) {
        res.destroy()
      }
    })
    res.on('error', () => undefined)

    const requestPath = (req.url ?? '').split('?')[0] ?? ''
    if (requestPath !== '/v1/assist/conversation') {
      closeWithJson(req, res, 404, { error: 'not_found' })
      return
    }
    if (req.method !== 'POST') {
      closeWithJson(req, res, 405, { error: 'method_not_allowed' })
      return
    }

    // Pause request stream immediately so ZERO untrusted body bytes are
    // buffered or parsed before header authentication completes.
    req.pause()
    const headers = buildHeaderMapFromRawHeaders(req.rawHeaders)

    void bridge
      .authenticateRequest(headers)
      .then((auth) => {
        if (req.destroyed || res.destroyed) {
          return
        }
        if (!auth.ok) {
          closeWithJson(req, res, auth.status, auth.body)
          return
        }

        // Pre-check declared Content-Length after authentication succeeds.
        const rawContentLength = readSingleHeaderValue(headers, 'content-length')
        if (rawContentLength !== undefined) {
          const declaredBytes = Number(rawContentLength)
          if (Number.isFinite(declaredBytes) && declaredBytes > MAX_ASSIST_BODY_BYTES) {
            closeWithJson(req, res, 413, { error: 'payload_too_large' })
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
          if (receivedBytes > MAX_ASSIST_BODY_BYTES) {
            oversized = true
            req.pause()
            closeWithJson(req, res, 413, { error: 'payload_too_large' })
            return
          }
          chunks.push(chunk)
        })

        req.on('end', () => {
          if (oversized) {
            return
          }
          const rawText = Buffer.concat(chunks).toString('utf8')
          let parsedBody: unknown
          try {
            parsedBody = JSON.parse(rawText)
          } catch {
            parsedBody = undefined
          }

          void bridge
            .completeAuthenticatedConversation(auth, parsedBody)
            .then((result) => {
              sendJsonResponse(res, result.status, result.body)
            })
            .catch(() => {
              sendJsonResponse(res, 500, {
                error: 'internal_error',
                spokenText: SAFE_INVALID_REQUEST_SPOKEN_TEXT,
              })
            })
        })

        req.resume()
      })
      .catch(() => {
        closeWithJson(req, res, 500, {
          error: 'internal_error',
          spokenText: SAFE_INVALID_REQUEST_SPOKEN_TEXT,
        })
      })
  })

  server.on('connection', (socket: Socket) => {
    activeSockets.add(socket)
    socket.on('close', () => {
      activeSockets.delete(socket)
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
    throw new Error('VoiceAssistHttpServer failed to resolve ephemeral TCP port')
  }

  const url = `http://127.0.0.1:${String(address.port)}`
  let stopPromise: Promise<void> | undefined

  const stop = (): Promise<void> => {
    if (stopPromise !== undefined) {
      return stopPromise
    }
    stopPromise = (async () => {
      for (const socket of Array.from(activeSockets)) {
        socket.destroy()
      }
      activeSockets.clear()
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
    })()
    return stopPromise
  }

  return Object.freeze({
    url,
    conversationUrl: `${url}/v1/assist/conversation`,
    port: address.port,
    bridge,
    stop,
  })
}
