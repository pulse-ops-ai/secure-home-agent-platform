/**
 * Strict offline RFC 7515 / RFC 7519 asymmetric compact JWS/JWT verifier using
 * Node's built-in `node:crypto` (Issue #32, ADR-0004).
 *
 * Security invariants:
 * - Zero external dependencies and zero live IdP/JWKS network fetches.
 * - Asymmetric algorithms ONLY (`EdDSA` Ed25519, `RS256` >= 2048-bit RSA,
 *   `ES256` P-256 with IEEE P1363 raw R||S signatures).
 * - Explicitly rejects `alg: "none"`, symmetric `HS*` algorithm confusion,
 *   header-embedded key parameters (`jwk`, `jku`, `x5u`, `x5c`, `x5t`,
 *   `x5t#S256`), `crit`, `b64`, `zip`, missing/unknown `kid`, and `alg`/`kid`
 *   mismatches.
 * - Strict canonical base64url decoding, fatal UTF-8 decoding, prototype-safe
 *   duplicate-key-free bounded-depth JSON parsing, and bounded max input size.
 * - Never includes raw credential bytes, decoded claims, or key material in
 *   thrown errors or failure outcomes.
 */
import {
  constants,
  createPublicKey,
  KeyObject,
  verify as verifySignature,
  type JsonWebKey,
} from 'node:crypto'

export const SUPPORTED_JWS_ALGORITHMS = ['EdDSA', 'RS256', 'ES256'] as const
export type SupportedJwsAlgorithm = (typeof SUPPORTED_JWS_ALGORITHMS)[number]

export const DEFAULT_CLOCK_SKEW_SECONDS = 5
export const MAX_CLOCK_SKEW_SECONDS = 60
export const DEFAULT_MAX_COMPACT_JWS_BYTES = 8192
export const MIN_MAX_COMPACT_JWS_BYTES = 256
export const MAX_MAX_COMPACT_JWS_BYTES = 16384

const MAX_JSON_DEPTH = 8
const MIN_RSA_MODULUS_BITS = 2048
const ED25519_SIGNATURE_BYTES = 64
const ES256_SIGNATURE_BYTES = 64

const SUPPORTED_ALG_SET: ReadonlySet<string> = new Set(SUPPORTED_JWS_ALGORITHMS)
const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])
const FORBIDDEN_HEADER_PARAMS: ReadonlySet<string> = new Set([
  'jwk',
  'jku',
  'x5u',
  'x5c',
  'x5t',
  'x5t#S256',
  'crit',
  'b64',
  'zip',
])
const FORBIDDEN_PRIVATE_JWK_PARAMS: ReadonlySet<string> = new Set([
  'd',
  'p',
  'q',
  'dp',
  'dq',
  'qi',
  'k',
  'oth',
])

// Linear-time O(n) character-class regexes only.
const BASE64URL_CHARSET_RE = /^[A-Za-z0-9_-]+$/
const ASCII_CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007f]/
const ASCII_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const PRINTABLE_IDENTIFIER_RE = /^[\x21-\x7e]{1,128}$/
const ALLOWED_TYP_RE = /^(?:at\+)?jwt$/i

const FATAL_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

export interface TrustedVerificationKeyInput {
  readonly kid: string
  readonly alg: SupportedJwsAlgorithm
  readonly publicKey: KeyObject | JsonWebKey
}

export interface TokenVerifierConfig {
  readonly issuer: string
  readonly audience: string
  readonly keys: readonly TrustedVerificationKeyInput[]
  readonly clockSkewSeconds?: number
  readonly maxCompactJwsBytes?: number
  readonly now?: () => Date
}

export class TokenVerifierConfigError extends Error {
  public constructor(message: string) {
    super(`Invalid caller token verifier configuration: ${message}`)
    this.name = 'TokenVerifierConfigError'
  }
}

export type TokenVerificationFailureReason =
  | 'MALFORMED_TOKEN'
  | 'TOKEN_TOO_LARGE'
  | 'PROTOTYPE_POLLUTION_REJECTED'
  | 'DUPLICATE_JSON_KEY'
  | 'INVALID_HEADER'
  | 'ALGORITHM_NONE_FORBIDDEN'
  | 'UNSUPPORTED_ALGORITHM'
  | 'FORBIDDEN_HEADER_PARAMETER'
  | 'MISSING_KEY_ID'
  | 'UNKNOWN_KEY_ID'
  | 'ALGORITHM_MISMATCH'
  | 'INVALID_SIGNATURE'
  | 'INVALID_PAYLOAD'
  | 'INVALID_ISSUER'
  | 'INVALID_AUDIENCE'
  | 'INVALID_SUBJECT'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_NOT_YET_VALID'
  | 'INVALID_ISSUED_AT'
  | 'INVALID_CLAIMS'

export interface VerifiedJwsHeader {
  readonly alg: SupportedJwsAlgorithm
  readonly kid: string
  readonly typ?: string
}

export interface VerifiedTokenClaims {
  readonly iss: string
  readonly sub: string
  readonly aud: readonly string[]
  readonly exp: number
  readonly nbf?: number
  readonly iat?: number
  readonly jti?: string
  readonly raw: Readonly<Record<string, unknown>>
}

export interface TokenVerificationSuccess {
  readonly ok: true
  readonly header: VerifiedJwsHeader
  readonly claims: VerifiedTokenClaims
}

export interface TokenVerificationFailure {
  readonly ok: false
  readonly problemCode: 'authentication.invalid' | 'authentication.expired'
  readonly reasonCode: TokenVerificationFailureReason
  readonly detail: string
}

export type TokenVerificationResult = TokenVerificationSuccess | TokenVerificationFailure

interface ResolvedTrustedKey {
  readonly kid: string
  readonly alg: SupportedJwsAlgorithm
  readonly keyObject: KeyObject
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function deepFreezeValue<T>(value: T, depth = 0): T {
  if (value === null || typeof value !== 'object' || depth > MAX_JSON_DEPTH + 2) {
    return value
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeValue(item, depth + 1)
    }
  } else {
    for (const key of Object.getOwnPropertyNames(value)) {
      deepFreezeValue((value as Record<string, unknown>)[key], depth + 1)
    }
  }
  return Object.freeze(value)
}

function decodeStrictBase64Url(segment: string): Buffer | undefined {
  if (segment.length === 0 || segment.length % 4 === 1 || !BASE64URL_CHARSET_RE.test(segment)) {
    return undefined
  }
  const decoded = Buffer.from(segment, 'base64url')
  if (decoded.length === 0 || decoded.toString('base64url') !== segment) {
    return undefined
  }
  return decoded
}

type JsonParseOutcome =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | {
      readonly ok: false
      readonly reason: 'PROTOTYPE_POLLUTION_REJECTED' | 'DUPLICATE_JSON_KEY' | 'MALFORMED_JSON'
    }

interface ScannerFrame {
  readonly kind: 'object' | 'array'
  readonly keys?: Set<string>
  expectKey?: boolean
}

/**
 * Linear-time O(n) RFC 8259 key & depth scanner executed over already-valid
 * JSON text so prototype-pollution keys (including Unicode-escaped variants),
 * duplicate object keys, and deeply nested payloads are rejected deterministically.
 */
function scanValidJsonObjectSafety(
  jsonText: string,
): 'ok' | 'PROTOTYPE_POLLUTION_REJECTED' | 'DUPLICATE_JSON_KEY' | 'MALFORMED_JSON' {
  const stack: ScannerFrame[] = []
  let i = 0
  const len = jsonText.length

  while (i < len) {
    const ch = jsonText.charCodeAt(i)
    // Skip JSON whitespace (SP, TAB, LF, CR)
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      i += 1
      continue
    }

    if (ch === 0x7b) {
      // '{'
      if (stack.length >= MAX_JSON_DEPTH) {
        return 'MALFORMED_JSON'
      }
      stack.push({ kind: 'object', keys: new Set<string>(), expectKey: true })
      i += 1
      continue
    }

    if (ch === 0x7d) {
      // '}'
      stack.pop()
      const parent = stack[stack.length - 1]
      if (parent !== undefined && parent.kind === 'object') {
        parent.expectKey = false
      }
      i += 1
      continue
    }

    if (ch === 0x5b) {
      // '['
      if (stack.length >= MAX_JSON_DEPTH) {
        return 'MALFORMED_JSON'
      }
      stack.push({ kind: 'array' })
      i += 1
      continue
    }

    if (ch === 0x5d) {
      // ']'
      stack.pop()
      const parent = stack[stack.length - 1]
      if (parent !== undefined && parent.kind === 'object') {
        parent.expectKey = false
      }
      i += 1
      continue
    }

    if (ch === 0x3a) {
      // ':'
      const top = stack[stack.length - 1]
      if (top !== undefined && top.kind === 'object') {
        top.expectKey = false
      }
      i += 1
      continue
    }

    if (ch === 0x2c) {
      // ','
      const top = stack[stack.length - 1]
      if (top !== undefined && top.kind === 'object') {
        top.expectKey = true
      }
      i += 1
      continue
    }

    if (ch === 0x22) {
      // '"'
      const start = i
      i += 1
      while (i < len) {
        const inner = jsonText.charCodeAt(i)
        if (inner === 0x5c) {
          // '\\' escape
          i += 2
          continue
        }
        if (inner === 0x22) {
          break
        }
        i += 1
      }
      if (i >= len) {
        return 'MALFORMED_JSON'
      }
      const end = i
      i += 1

      const top = stack[stack.length - 1]
      if (top !== undefined && top.kind === 'object' && top.expectKey === true) {
        const decodedKey = JSON.parse(jsonText.slice(start, end + 1)) as string
        if (FORBIDDEN_PROTOTYPE_KEYS.has(decodedKey)) {
          return 'PROTOTYPE_POLLUTION_REJECTED'
        }
        if (top.keys?.has(decodedKey)) {
          return 'DUPLICATE_JSON_KEY'
        }
        top.keys?.add(decodedKey)
      }
      continue
    }

    i += 1
  }

  return 'ok'
}

function copyToNullProto(node: unknown, depth: number): unknown {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error('JSON depth exceeded')
  }
  if (node === null || typeof node !== 'object') {
    return node
  }
  if (Array.isArray(node)) {
    return node.map((item) => copyToNullProto(item, depth + 1))
  }
  const safeObj = Object.create(null) as Record<string, unknown>
  for (const key of Object.getOwnPropertyNames(node)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      throw new Error('Forbidden prototype key')
    }
    Object.defineProperty(safeObj, key, {
      value: copyToNullProto((node as Record<string, unknown>)[key], depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return safeObj
}

function parseSafeJsonObject(bytes: Buffer): JsonParseOutcome {
  let text: string
  try {
    text = FATAL_UTF8_DECODER.decode(bytes)
  } catch {
    return { ok: false, reason: 'MALFORMED_JSON' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'MALFORMED_JSON' }
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, reason: 'MALFORMED_JSON' }
  }

  const safety = scanValidJsonObjectSafety(text)
  if (safety !== 'ok') {
    return { ok: false, reason: safety }
  }

  try {
    const safeCopy = copyToNullProto(parsed, 0) as Record<string, unknown>
    return { ok: true, value: safeCopy }
  } catch {
    return { ok: false, reason: 'PROTOTYPE_POLLUTION_REJECTED' }
  }
}

function resolveTrustedKey(entry: TrustedVerificationKeyInput): ResolvedTrustedKey {
  if (typeof entry.kid !== 'string' || !PRINTABLE_IDENTIFIER_RE.test(entry.kid)) {
    throw new TokenVerifierConfigError('every trusted key requires a valid printable ASCII kid')
  }
  if (!SUPPORTED_ALG_SET.has(entry.alg)) {
    throw new TokenVerifierConfigError(
      `unsupported algorithm for kid "${entry.kid}"; only EdDSA, RS256, and ES256 are permitted`,
    )
  }

  let keyObject: KeyObject
  if (entry.publicKey instanceof KeyObject) {
    keyObject = entry.publicKey
  } else {
    if (!isPlainRecord(entry.publicKey)) {
      throw new TokenVerifierConfigError(`key "${entry.kid}" must be a public KeyObject or JWK`)
    }
    const rawJwk = entry.publicKey as Record<string, unknown>
    for (const keyName of Object.getOwnPropertyNames(rawJwk)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(keyName) || FORBIDDEN_PRIVATE_JWK_PARAMS.has(keyName)) {
        throw new TokenVerifierConfigError(
          `key "${entry.kid}" JWK must contain public parameters only`,
        )
      }
    }
    if (rawJwk['kty'] === 'oct') {
      throw new TokenVerifierConfigError(
        `key "${entry.kid}" must be an asymmetric public key, not symmetric kty "oct"`,
      )
    }
    if (rawJwk['use'] !== undefined && rawJwk['use'] !== 'sig') {
      throw new TokenVerifierConfigError(
        `key "${entry.kid}" JWK use parameter must be "sig" when present`,
      )
    }
    if (rawJwk['alg'] !== undefined && rawJwk['alg'] !== entry.alg) {
      throw new TokenVerifierConfigError(
        `key "${entry.kid}" JWK alg parameter must match configured alg "${entry.alg}"`,
      )
    }
    try {
      keyObject = createPublicKey({ key: entry.publicKey, format: 'jwk' })
    } catch {
      throw new TokenVerifierConfigError(`key "${entry.kid}" failed public JWK parsing`)
    }
  }

  if (keyObject.type !== 'public') {
    throw new TokenVerifierConfigError(`key "${entry.kid}" must be a public key`)
  }

  if (entry.alg === 'EdDSA') {
    if (keyObject.asymmetricKeyType !== 'ed25519') {
      throw new TokenVerifierConfigError(`key "${entry.kid}" for EdDSA must be an Ed25519 key`)
    }
  } else if (entry.alg === 'RS256') {
    const modulusLength = keyObject.asymmetricKeyDetails?.modulusLength ?? 0
    if (keyObject.asymmetricKeyType !== 'rsa' || modulusLength < MIN_RSA_MODULUS_BITS) {
      throw new TokenVerifierConfigError(
        `key "${entry.kid}" for RS256 must be an RSA key with modulus >= ${String(MIN_RSA_MODULUS_BITS)} bits`,
      )
    }
  } else {
    // ES256
    const namedCurve = keyObject.asymmetricKeyDetails?.namedCurve
    if (keyObject.asymmetricKeyType !== 'ec' || namedCurve !== 'prime256v1') {
      throw new TokenVerifierConfigError(`key "${entry.kid}" for ES256 must use curve P-256`)
    }
  }

  return Object.freeze({
    kid: entry.kid,
    alg: entry.alg,
    keyObject,
  })
}

function verifyAsymmetricSignature(
  trustedKey: ResolvedTrustedKey,
  signingInput: Buffer,
  signatureBytes: Buffer,
): boolean {
  try {
    if (trustedKey.alg === 'EdDSA') {
      if (signatureBytes.length !== ED25519_SIGNATURE_BYTES) {
        return false
      }
      return verifySignature(null, signingInput, trustedKey.keyObject, signatureBytes)
    }
    if (trustedKey.alg === 'ES256') {
      if (signatureBytes.length !== ES256_SIGNATURE_BYTES) {
        return false
      }
      return verifySignature(
        'sha256',
        signingInput,
        { key: trustedKey.keyObject, dsaEncoding: 'ieee-p1363' },
        signatureBytes,
      )
    }
    // RS256
    return verifySignature(
      'sha256',
      signingInput,
      { key: trustedKey.keyObject, padding: constants.RSA_PKCS1_PADDING },
      signatureBytes,
    )
  } catch {
    return false
  }
}

function makeFailure(
  reasonCode: TokenVerificationFailureReason,
  detail: string,
  problemCode: 'authentication.invalid' | 'authentication.expired' = 'authentication.invalid',
): TokenVerificationFailure {
  return Object.freeze({
    ok: false,
    problemCode,
    reasonCode,
    detail,
  })
}

/**
 * Offline asymmetric compact JWS/JWT verifier backed by explicit trusted keys.
 */
export class LocalAsymmetricTokenVerifier {
  public readonly issuer: string
  public readonly audience: string
  public readonly clockSkewSeconds: number
  public readonly maxCompactJwsBytes: number
  private readonly trustedKeys: ReadonlyMap<string, ResolvedTrustedKey>
  private readonly now: () => Date

  public constructor(config: TokenVerifierConfig) {
    if (
      typeof config.issuer !== 'string' ||
      config.issuer.trim().length === 0 ||
      config.issuer.trim() !== config.issuer ||
      config.issuer.length > 512 ||
      ASCII_CONTROL_CHAR_RE.test(config.issuer)
    ) {
      throw new TokenVerifierConfigError('issuer must be a non-empty string without control chars')
    }

    if (
      typeof config.audience !== 'string' ||
      config.audience.trim().length === 0 ||
      config.audience.trim() !== config.audience ||
      config.audience.length > 256 ||
      ASCII_CONTROL_CHAR_RE.test(config.audience)
    ) {
      throw new TokenVerifierConfigError(
        'audience must be a non-empty string without control chars',
      )
    }

    const skew = config.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS
    if (
      typeof skew !== 'number' ||
      !Number.isFinite(skew) ||
      skew < 0 ||
      skew > MAX_CLOCK_SKEW_SECONDS
    ) {
      throw new TokenVerifierConfigError(
        `clockSkewSeconds must be a finite number between 0 and ${String(MAX_CLOCK_SKEW_SECONDS)}`,
      )
    }

    const maxBytes = config.maxCompactJwsBytes ?? DEFAULT_MAX_COMPACT_JWS_BYTES
    if (
      typeof maxBytes !== 'number' ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < MIN_MAX_COMPACT_JWS_BYTES ||
      maxBytes > MAX_MAX_COMPACT_JWS_BYTES
    ) {
      throw new TokenVerifierConfigError(
        `maxCompactJwsBytes must be an integer between ${String(MIN_MAX_COMPACT_JWS_BYTES)} and ${String(MAX_MAX_COMPACT_JWS_BYTES)}`,
      )
    }

    if (!Array.isArray(config.keys) || config.keys.length === 0) {
      throw new TokenVerifierConfigError('at least one trusted public verification key is required')
    }

    const keyMap = new Map<string, ResolvedTrustedKey>()
    for (const rawKey of config.keys) {
      const resolved = resolveTrustedKey(rawKey)
      if (keyMap.has(resolved.kid)) {
        throw new TokenVerifierConfigError(`duplicate trusted key id "${resolved.kid}"`)
      }
      keyMap.set(resolved.kid, resolved)
    }

    this.issuer = config.issuer
    this.audience = config.audience
    this.clockSkewSeconds = skew
    this.maxCompactJwsBytes = maxBytes
    this.trustedKeys = keyMap
    this.now = config.now ?? (() => new Date())
  }

  public get trustedKeyIds(): readonly string[] {
    return Object.freeze([...this.trustedKeys.keys()].sort())
  }

  public verify(compactJws: string): TokenVerificationResult {
    if (typeof compactJws !== 'string' || compactJws.length === 0) {
      return makeFailure('MALFORMED_TOKEN', 'Authentication credential must be a compact JWS.')
    }

    if (Buffer.byteLength(compactJws, 'utf8') > this.maxCompactJwsBytes) {
      return makeFailure(
        'TOKEN_TOO_LARGE',
        'Authentication credential exceeds maximum allowed size.',
      )
    }

    if (ASCII_CONTROL_OR_WHITESPACE_RE.test(compactJws)) {
      return makeFailure(
        'MALFORMED_TOKEN',
        'Authentication credential contains invalid characters.',
      )
    }

    const parts = compactJws.split('.')
    if (parts.length !== 3) {
      return makeFailure(
        'MALFORMED_TOKEN',
        'Authentication credential must have exactly three JWS segments.',
      )
    }

    const encodedHeader = parts[0]
    const encodedPayload = parts[1]
    const encodedSignature = parts[2]
    if (
      encodedHeader === undefined ||
      encodedPayload === undefined ||
      encodedSignature === undefined
    ) {
      return makeFailure('MALFORMED_TOKEN', 'Authentication credential is malformed.')
    }

    const headerBytes = decodeStrictBase64Url(encodedHeader)
    const payloadBytes = decodeStrictBase64Url(encodedPayload)
    if (headerBytes === undefined || payloadBytes === undefined) {
      return makeFailure(
        'MALFORMED_TOKEN',
        'Authentication credential contains invalid base64url segments.',
      )
    }

    // Parse and validate JWS header strictly before any cryptographic call
    // (including checking alg: "none" before rejecting an empty signature).
    const parsedHeader = parseSafeJsonObject(headerBytes)
    if (!parsedHeader.ok) {
      if (parsedHeader.reason === 'PROTOTYPE_POLLUTION_REJECTED') {
        return makeFailure(
          'PROTOTYPE_POLLUTION_REJECTED',
          'Authentication credential header contains forbidden prototype keys.',
        )
      }
      if (parsedHeader.reason === 'DUPLICATE_JSON_KEY') {
        return makeFailure(
          'DUPLICATE_JSON_KEY',
          'Authentication credential header contains duplicate JSON keys.',
        )
      }
      return makeFailure('INVALID_HEADER', 'Authentication credential header is not valid JSON.')
    }

    const rawHeader = parsedHeader.value
    for (const key of Object.keys(rawHeader)) {
      if (FORBIDDEN_HEADER_PARAMS.has(key)) {
        return makeFailure(
          'FORBIDDEN_HEADER_PARAMETER',
          'Authentication credential header contains a disallowed JWS parameter.',
        )
      }
    }

    const rawAlg = rawHeader['alg']
    if (typeof rawAlg !== 'string' || rawAlg.length === 0) {
      return makeFailure('INVALID_HEADER', 'Authentication credential header is missing alg.')
    }
    if (rawAlg.toLowerCase() === 'none') {
      return makeFailure(
        'ALGORITHM_NONE_FORBIDDEN',
        'Unsigned JWS algorithm "none" is strictly forbidden.',
      )
    }
    if (!SUPPORTED_ALG_SET.has(rawAlg)) {
      return makeFailure(
        'UNSUPPORTED_ALGORITHM',
        'Authentication credential uses an unsupported signing algorithm.',
      )
    }
    const alg = rawAlg as SupportedJwsAlgorithm

    const rawTyp = rawHeader['typ']
    let typ: string | undefined
    if (rawTyp !== undefined) {
      if (typeof rawTyp !== 'string' || !ALLOWED_TYP_RE.test(rawTyp)) {
        return makeFailure(
          'INVALID_HEADER',
          'Authentication credential header has an unsupported typ value.',
        )
      }
      typ = rawTyp
    }

    const rawKid = rawHeader['kid']
    if (typeof rawKid !== 'string' || !PRINTABLE_IDENTIFIER_RE.test(rawKid)) {
      return makeFailure('MISSING_KEY_ID', 'Authentication credential header requires a valid kid.')
    }

    const trustedKey = this.trustedKeys.get(rawKid)
    if (trustedKey === undefined) {
      return makeFailure('UNKNOWN_KEY_ID', 'Authentication credential key id is not trusted.')
    }

    if (trustedKey.alg !== alg) {
      return makeFailure(
        'ALGORITHM_MISMATCH',
        'Authentication credential algorithm does not match the configured trusted key.',
      )
    }

    const signatureBytes = decodeStrictBase64Url(encodedSignature)
    if (signatureBytes === undefined) {
      return makeFailure(
        'MALFORMED_TOKEN',
        'Authentication credential signature segment is missing or malformed.',
      )
    }

    // Cryptographic signature verification BEFORE trusting any payload claims.
    const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'ascii')
    if (!verifyAsymmetricSignature(trustedKey, signingInput, signatureBytes)) {
      return makeFailure('INVALID_SIGNATURE', 'Authentication credential signature is invalid.')
    }

    // Parse payload safely only after cryptographic verification succeeded.
    const parsedPayload = parseSafeJsonObject(payloadBytes)
    if (!parsedPayload.ok) {
      if (parsedPayload.reason === 'PROTOTYPE_POLLUTION_REJECTED') {
        return makeFailure(
          'PROTOTYPE_POLLUTION_REJECTED',
          'Authentication credential payload contains forbidden prototype keys.',
        )
      }
      if (parsedPayload.reason === 'DUPLICATE_JSON_KEY') {
        return makeFailure(
          'DUPLICATE_JSON_KEY',
          'Authentication credential payload contains duplicate JSON keys.',
        )
      }
      return makeFailure('INVALID_PAYLOAD', 'Authentication credential payload is not valid JSON.')
    }

    const rawClaims = parsedPayload.value

    // Issuer check (exact match against configured trusted issuer).
    const iss = rawClaims['iss']
    if (typeof iss !== 'string' || iss !== this.issuer) {
      return makeFailure('INVALID_ISSUER', 'Authentication credential issuer is not trusted.')
    }

    // Audience check (exact match in string or string array).
    const rawAud = rawClaims['aud']
    let audList: string[]
    if (typeof rawAud === 'string') {
      if (rawAud.length === 0) {
        return makeFailure('INVALID_AUDIENCE', 'Authentication credential audience is invalid.')
      }
      audList = [rawAud]
    } else if (Array.isArray(rawAud) && rawAud.length > 0) {
      audList = []
      for (const entry of rawAud) {
        if (typeof entry !== 'string' || entry.length === 0) {
          return makeFailure('INVALID_AUDIENCE', 'Authentication credential audience is invalid.')
        }
        audList.push(entry)
      }
    } else {
      return makeFailure('INVALID_AUDIENCE', 'Authentication credential audience is missing.')
    }

    if (!audList.includes(this.audience)) {
      return makeFailure(
        'INVALID_AUDIENCE',
        'Authentication credential is not intended for this audience.',
      )
    }

    // Subject check (required non-empty bounded stable identifier).
    const sub = rawClaims['sub']
    if (
      typeof sub !== 'string' ||
      sub.length === 0 ||
      sub.length > 256 ||
      sub.trim() !== sub ||
      ASCII_CONTROL_CHAR_RE.test(sub)
    ) {
      return makeFailure(
        'INVALID_SUBJECT',
        'Authentication credential subject claim is missing or invalid.',
      )
    }

    // Temporal claims check with injectable clock and bounded clock skew.
    const nowMs = this.now().getTime()
    if (!Number.isFinite(nowMs)) {
      return makeFailure('INVALID_CLAIMS', 'System clock returned an invalid timestamp.')
    }
    const nowSeconds = nowMs / 1000

    const exp = rawClaims['exp']
    if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= 0) {
      return makeFailure(
        'INVALID_CLAIMS',
        'Authentication credential requires a valid numeric exp claim.',
      )
    }
    if (nowSeconds >= exp + this.clockSkewSeconds) {
      return makeFailure(
        'TOKEN_EXPIRED',
        'Authentication credential has expired.',
        'authentication.expired',
      )
    }

    const rawNbf = rawClaims['nbf']
    let nbf: number | undefined
    if (rawNbf !== undefined) {
      if (typeof rawNbf !== 'number' || !Number.isFinite(rawNbf) || rawNbf <= 0) {
        return makeFailure('INVALID_CLAIMS', 'Authentication credential has an invalid nbf claim.')
      }
      if (rawNbf >= exp) {
        return makeFailure(
          'INVALID_CLAIMS',
          'Authentication credential has a contradictory nbf/exp validity window.',
        )
      }
      if (nowSeconds + this.clockSkewSeconds < rawNbf) {
        return makeFailure('TOKEN_NOT_YET_VALID', 'Authentication credential is not yet valid.')
      }
      nbf = rawNbf
    }

    const rawIat = rawClaims['iat']
    let iat: number | undefined
    if (rawIat !== undefined) {
      if (typeof rawIat !== 'number' || !Number.isFinite(rawIat) || rawIat <= 0) {
        return makeFailure('INVALID_CLAIMS', 'Authentication credential has an invalid iat claim.')
      }
      if (rawIat > exp) {
        return makeFailure(
          'INVALID_CLAIMS',
          'Authentication credential has a contradictory iat/exp validity window.',
        )
      }
      if (rawIat > nowSeconds + this.clockSkewSeconds) {
        return makeFailure(
          'INVALID_ISSUED_AT',
          'Authentication credential iat claim is in the future.',
        )
      }
      iat = rawIat
    }

    const rawJti = rawClaims['jti']
    let jti: string | undefined
    if (rawJti !== undefined) {
      if (typeof rawJti !== 'string' || !PRINTABLE_IDENTIFIER_RE.test(rawJti)) {
        return makeFailure('INVALID_CLAIMS', 'Authentication credential has an invalid jti claim.')
      }
      jti = rawJti
    }

    const header: VerifiedJwsHeader = Object.freeze({
      alg,
      kid: trustedKey.kid,
      ...(typ !== undefined ? { typ } : {}),
    })

    const claims: VerifiedTokenClaims = Object.freeze({
      iss,
      sub,
      aud: Object.freeze(audList),
      exp,
      ...(nbf !== undefined ? { nbf } : {}),
      ...(iat !== undefined ? { iat } : {}),
      ...(jti !== undefined ? { jti } : {}),
      raw: deepFreezeValue(rawClaims),
    })

    return Object.freeze({
      ok: true,
      header,
      claims,
    })
  }
}

export function createTokenVerifier(config: TokenVerifierConfig): LocalAsymmetricTokenVerifier {
  return new LocalAsymmetricTokenVerifier(config)
}
