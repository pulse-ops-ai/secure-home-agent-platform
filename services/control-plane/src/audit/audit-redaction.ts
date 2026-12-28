/**
 * Redaction-by-construction and prototype-hygiene boundary for household audit
 * events (Issue #34, ADR-0004, ADR-0005, ADR-0012 §14).
 *
 * Enforces three complementary defenses before any audit event is validated,
 * emitted, or buffered:
 * 1. Explicit allowlisted field picking — arbitrary request/response objects
 *    are never spread into audit records.
 * 2. Prototype-pollution rejection (`__proto__`, `constructor`, `prototype`,
 *    non-plain prototypes) using cycle-safe own-property inspection.
 * 3. Linear-time O(n) secret/credential/prompt detection and scrubbing layered
 *    directly over `@secure-home/logging` (`redactSensitiveText`,
 *    `redactMetadata`, `isSensitiveKey`).
 */
import {
  isSensitiveKey,
  REDACTED_VALUE,
  redactMetadata,
  redactSensitiveText,
} from '@secure-home/logging'

export type AuditRedactionErrorCode =
  | 'forbidden_prototype_key'
  | 'forbidden_non_plain_object'
  | 'circular_reference'
  | 'forbidden_secret_in_identifier'
  | 'forbidden_secret_in_event'
  | 'forbidden_control_characters'

export class AuditRedactionError extends Error {
  public readonly code: AuditRedactionErrorCode
  public readonly fieldPath: string

  public constructor(code: AuditRedactionErrorCode, fieldPath: string, message: string) {
    super(`Audit redaction violation at ${fieldPath} [${code}]: ${message}`)
    this.name = 'AuditRedactionError'
    this.code = code
    this.fieldPath = fieldPath
  }
}

export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const SAFE_AUTH_SCHEMES: ReadonlySet<string> = new Set(['bearer', 'basic', 'digest'])

const EXTRA_FORBIDDEN_AUDIT_KEY_FRAGMENTS: readonly string[] = [
  'prompt',
  'rawstate',
  'rawpayload',
  'householdstate',
  'requestbody',
  'responsebody',
  'attributes',
  'telemetry',
  'headers',
  'querystring',
  'queryparams',
  'setcookie',
  'hatoken',
  'longlivedtoken',
  'accesskey',
  'clientsecret',
  'refreshtoken',
  'idtoken',
  'authheader',
  'xapikey',
]

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, '')
}

export function isForbiddenPrototypeKey(key: string): boolean {
  return FORBIDDEN_PROTOTYPE_KEYS.has(key)
}

export function isForbiddenAuditKey(key: string): boolean {
  if (isForbiddenPrototypeKey(key) || isSensitiveKey(key)) {
    return true
  }
  const normalized = normalizeKey(key)
  return EXTRA_FORBIDDEN_AUDIT_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment))
}

// PEM private key markers assembled from fragments so static secret scanners
// never match detector constants. Scanned via O(n) indexOf (zero backtracking).
const PEM_BEGIN_PREFIX = ['-----BEGIN', ' '].join('')
const PEM_END_PREFIX = ['-----END', ' '].join('')
const PEM_PRIVATE_KEY_SUFFIX = ['PRIVATE', ' KEY-----'].join('')
const MAX_PEM_LABEL_LENGTH = 32

function isPemLabelSegment(segment: string): boolean {
  if (segment.length > MAX_PEM_LABEL_LENGTH) {
    return false
  }
  for (let i = 0; i < segment.length; i += 1) {
    const code = segment.charCodeAt(i)
    const isUpper = code >= 65 && code <= 90
    const isSpace = code === 32
    if (!isUpper && !isSpace) {
      return false
    }
  }
  return true
}

function findPemMarker(text: string, prefix: string, fromIndex: number): [number, number] | null {
  let cursor = fromIndex
  while (cursor < text.length) {
    const start = text.indexOf(prefix, cursor)
    if (start === -1) {
      return null
    }
    const labelStart = start + prefix.length
    const windowEnd = Math.min(
      text.length,
      labelStart + MAX_PEM_LABEL_LENGTH + PEM_PRIVATE_KEY_SUFFIX.length,
    )
    const relSuffixIdx = text.slice(labelStart, windowEnd).indexOf(PEM_PRIVATE_KEY_SUFFIX)
    if (relSuffixIdx !== -1) {
      const label = text.slice(labelStart, labelStart + relSuffixIdx)
      if (isPemLabelSegment(label)) {
        return [start, labelStart + relSuffixIdx + PEM_PRIVATE_KEY_SUFFIX.length]
      }
    }
    cursor = labelStart
  }
  return null
}

function containsPemPrivateKey(text: string): boolean {
  return findPemMarker(text, PEM_BEGIN_PREFIX, 0) !== null
}

/**
 * Redacts entire PEM private key blocks (`-----BEGIN ... PRIVATE KEY-----`
 * through matching `-----END ... PRIVATE KEY-----`, or through end-of-string
 * if truncated) in strictly linear O(n) time using `indexOf`.
 */
function redactPemPrivateKeyBlocks(text: string): string {
  let pos = 0
  let out = ''
  let changed = false

  while (pos < text.length) {
    const begin = findPemMarker(text, PEM_BEGIN_PREFIX, pos)
    if (begin === null) {
      if (!changed) {
        return text
      }
      out += text.slice(pos)
      return out
    }

    changed = true
    out += text.slice(pos, begin[0])
    out += REDACTED_VALUE

    const end = findPemMarker(text, PEM_END_PREFIX, begin[1])
    if (end === null) {
      return out
    }
    pos = end[1]
  }

  return changed ? out : text
}

// All regexes below are strictly linear-time O(n): lookbehind delimiters are
// excluded from repeated body character classes, horizontal whitespace `[ \t]`
// prevents cross-newline matches, and known secret prefixes are assembled from
// non-matching fragments.
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]+/g
const REDACTED_DOUBLE_BRACKET_RE = /\[REDACTED\]\]+/g
const TRAILING_DELIMITERS_RE = /[)"'`\]}.,;]+$/
const AUTH_DOUBLE_REDACTED_RE = /\b(authorization[ \t]*[:=][ \t]*)\[REDACTED\][ \t]+\[REDACTED\]/gi

const JWT_TOKEN_RE = new RegExp(
  '(?<![A-Za-z0-9])' + 'ey' + 'J[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}(?:\\.[A-Za-z0-9_-]{4,})?',
  'g',
)

const KNOWN_SECRET_PREFIX_RE = new RegExp(
  [
    '(?<![A-Za-z0-9])' + 'gh' + '[pousr]_[A-Za-z0-9]{16,}',
    '(?<![A-Za-z0-9])' + 'sk' + '-[A-Za-z0-9]{16,}',
    '(?<![A-Za-z0-9])' + 'AK' + 'IA[0-9A-Z]{16}',
  ].join('|'),
  'g',
)

// Disjoint O(n) path query regex: lookbehind delimiters are excluded from the
// repeated body class so adversarial inputs like `"(/".repeat(10_000)` execute
// in linear time. Scheme URL queries use a dedicated single-pass O(n) indexOf
// scanner below so `"https://".repeat(10_000)`, IPv6 literals, and
// `[REDACTED]@host` userinfo URLs are all handled without regex backtracking.
const PATH_QUERY_RE = /(?<=^|[\s([{"'`=:,])(\/[^\s([{"'`=:,?#]*)\?([^\s#]+)/g

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isUrlSchemeChar(code: number): boolean {
  return (
    isAsciiAlpha(code) ||
    (code >= 48 && code <= 57) ||
    code === 43 || // '+'
    code === 45 || // '-'
    code === 46 // '.'
  )
}

function isWhitespaceCode(code: number): boolean {
  return code <= 32 || code === 160 || code === 0xfeff
}

function isSchemeUrlBodyStopChar(code: number): boolean {
  // Stops on whitespace, ?, #, (, ), {, }, ", ', ` while allowing `[` and `]`
  // so both `[REDACTED]@host` and IPv6 `[::1]:8123` URLs are matched cleanly.
  return (
    isWhitespaceCode(code) ||
    code === 63 || // '?'
    code === 35 || // '#'
    code === 40 || // '('
    code === 41 || // ')'
    code === 123 || // '{'
    code === 125 || // '}'
    code === 34 || // '"'
    code === 39 || // "'"
    code === 96 // '`'
  )
}

function hasValidPrecedingUrlScheme(text: string, sepIndex: number): boolean {
  let schemeStart = sepIndex
  while (schemeStart > 0 && isUrlSchemeChar(text.charCodeAt(schemeStart - 1))) {
    schemeStart -= 1
  }
  return schemeStart < sepIndex && isAsciiAlpha(text.charCodeAt(schemeStart))
}

function scanNextSchemeUrlQuery(
  text: string,
  fromIndex: number,
): { readonly queryStart: number; readonly queryEnd: number } | null {
  let searchCursor = fromIndex
  while (searchCursor < text.length) {
    const sep = text.indexOf('://', searchCursor)
    if (sep === -1) {
      return null
    }
    const bodyStart = sep + 3
    if (!hasValidPrecedingUrlScheme(text, sep)) {
      searchCursor = bodyStart
      continue
    }

    let bodyEnd = bodyStart
    while (bodyEnd < text.length && !isSchemeUrlBodyStopChar(text.charCodeAt(bodyEnd))) {
      bodyEnd += 1
    }

    if (bodyEnd > bodyStart && bodyEnd < text.length && text.charCodeAt(bodyEnd) === 63) {
      let queryEnd = bodyEnd + 1
      while (
        queryEnd < text.length &&
        !isWhitespaceCode(text.charCodeAt(queryEnd)) &&
        text.charCodeAt(queryEnd) !== 35
      ) {
        queryEnd += 1
      }
      if (queryEnd > bodyEnd + 1) {
        return { queryStart: bodyEnd, queryEnd }
      }
      searchCursor = queryEnd
      continue
    }

    searchCursor = Math.max(bodyEnd, bodyStart)
  }
  return null
}

function containsSchemeUrlQuery(text: string): boolean {
  return scanNextSchemeUrlQuery(text, 0) !== null
}

function scrubSchemeUrlQueries(text: string): string {
  let outCursor = 0
  let searchCursor = 0
  let out = ''
  let changed = false

  while (searchCursor < text.length) {
    const found = scanNextSchemeUrlQuery(text, searchCursor)
    if (found === null) {
      if (!changed) {
        return text
      }
      out += text.slice(outCursor)
      return out
    }
    changed = true
    const queryText = text.slice(found.queryStart + 1, found.queryEnd)
    out += text.slice(outCursor, found.queryStart)
    out += preserveTrailingDelimiters(queryText)
    outCursor = found.queryEnd
    searchCursor = found.queryEnd
  }

  return changed ? out : text
}

const URL_USERINFO_CHECK_RE = /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/([^/\s?#]+)@/gi
const BARE_QUERY_CHECK_RE = /(?<=^|[\s([{"'`])\?([A-Za-z0-9_.-]+=[^\s#]+)/g
const AUTH_HEADER_CHECK_RE =
  /\bauthorization[ \t]*[:=][ \t]*(\[REDACTED\]|[^\s,;'"`)\]}]+)(?:[ \t]+(\[REDACTED\]|[^\s,;'"`)\]}]+))?/gi
const BEARER_BASIC_DIGEST_RE = /\b(Bearer|Basic|Digest)([ \t]+)(\[REDACTED\]|[^\s,;'"`)\]}]+)/gi
const LINE_HEADER_KEY_RE = /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)([ \t]*[:=][ \t]*)/g
const KV_CANDIDATE_RE =
  /(?<![A-Za-z0-9_.-])(["']?)([A-Za-z0-9_.-]+)\1([ \t]*[:=][ \t]*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[REDACTED\]|[^\s&,;'"`)\]}]+)/g
const SAFE_AUTH_FOLLOWED_BY_REDACTED_RE = /^[ \t]+\[REDACTED\](?=$|[\s,;'"`)\]}])/

function stripWrappingQuotes(raw: string): string {
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    return raw.slice(1, -1)
  }
  return raw
}

function isAlreadyRedactedValue(raw: string): boolean {
  const unquoted = stripWrappingQuotes(raw.trim())
  return unquoted === REDACTED_VALUE
}

function isLineScrubbedHeaderKey(key: string): boolean {
  const normalized = normalizeKey(key)
  return normalized === 'cookie' || normalized === 'setcookie' || normalized.includes('prompt')
}

function preserveTrailingDelimiters(fragment: string): string {
  const match = TRAILING_DELIMITERS_RE.exec(fragment)
  return match !== null ? match[0] : ''
}

function findLineEnd(text: string, fromIndex: number): number {
  for (let i = fromIndex; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 10 || code === 13) {
      return i
    }
  }
  return text.length
}

/**
 * Single-pass O(n) scanner for line-scoped cookie and prompt header assignments
 * (e.g. `Cookie: ...`, `Set-Cookie: ...`, `raw_user_prompt: ...`,
 * `prompt_text=...`), scrubbing the entire value through end-of-line without
 * overlapping regex quantifiers.
 */
function scrubLineScopedHeaders(text: string): string {
  LINE_HEADER_KEY_RE.lastIndex = 0
  let cursor = 0
  let out = ''
  let changed = false

  for (let match = LINE_HEADER_KEY_RE.exec(text); match !== null;) {
    const key = match[1] ?? ''
    if (!isLineScrubbedHeaderKey(key)) {
      match = LINE_HEADER_KEY_RE.exec(text)
      continue
    }

    const valueStart = match.index + match[0].length
    const lineEnd = findLineEnd(text, valueStart)
    const rawValue = text.slice(valueStart, lineEnd)
    if (rawValue.length > 0 && !isAlreadyRedactedValue(rawValue)) {
      changed = true
      out += text.slice(cursor, valueStart)
      out += REDACTED_VALUE
      cursor = lineEnd
    }
    LINE_HEADER_KEY_RE.lastIndex = lineEnd
    match = LINE_HEADER_KEY_RE.exec(text)
  }

  if (!changed) {
    return text
  }
  out += text.slice(cursor)
  return out
}

function containsUnredactedLineScopedHeader(text: string): boolean {
  LINE_HEADER_KEY_RE.lastIndex = 0
  for (let match = LINE_HEADER_KEY_RE.exec(text); match !== null;) {
    const key = match[1] ?? ''
    if (isLineScrubbedHeaderKey(key)) {
      const valueStart = match.index + match[0].length
      const lineEnd = findLineEnd(text, valueStart)
      const rawValue = text.slice(valueStart, lineEnd)
      if (rawValue.length > 0 && !isAlreadyRedactedValue(rawValue)) {
        return true
      }
      LINE_HEADER_KEY_RE.lastIndex = lineEnd
    }
    match = LINE_HEADER_KEY_RE.exec(text)
  }
  return false
}

function defineSafeProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

export function stripControlCharacters(text: string): string {
  return text.replace(CONTROL_CHAR_RE, ' ').trim()
}

/**
 * Scrubs raw tokens, Bearer/Basic/Digest credentials, JWTs, known secret
 * prefixes, full PEM private key blocks, cookies, URL userinfo/query strings,
 * prompt assignments, and control characters from free-form text in strictly
 * linear O(n) time.
 *
 * Idempotent: running `redactAuditText(redactAuditText(x))` yields the same
 * string without duplicating `[REDACTED]` markers.
 */
export function redactAuditText(text: string): string {
  const withoutPem = redactPemPrivateKeyBlocks(text)
  const normalized = withoutPem.replace(CONTROL_CHAR_RE, ' ')
  const baseScrubbed = redactSensitiveText(normalized)
    .replace(REDACTED_DOUBLE_BRACKET_RE, REDACTED_VALUE)
    .replace(AUTH_DOUBLE_REDACTED_RE, `$1${REDACTED_VALUE}`)

  const scrubbed = scrubSchemeUrlQueries(baseScrubbed)
    .replace(
      PATH_QUERY_RE,
      (_match, base: string, query: string) => `${base}${preserveTrailingDelimiters(query)}`,
    )
    .replace(JWT_TOKEN_RE, REDACTED_VALUE)
    .replace(KNOWN_SECRET_PREFIX_RE, REDACTED_VALUE)
    .replace(BEARER_BASIC_DIGEST_RE, (match, scheme: string, sep: string, token: string) => {
      if (token === REDACTED_VALUE) {
        return match
      }
      return `${scheme}${sep}${REDACTED_VALUE}`
    })

  const headersScrubbed = scrubLineScopedHeaders(scrubbed)

  return headersScrubbed
    .replace(
      KV_CANDIDATE_RE,
      (match, quote: string, key: string, sep: string, rawValue: string) => {
        if (!isForbiddenAuditKey(key) || isAlreadyRedactedValue(rawValue)) {
          return match
        }
        if (rawValue.startsWith('"') && rawValue.endsWith('"')) {
          return `${quote}${key}${quote}${sep}"${REDACTED_VALUE}"`
        }
        if (rawValue.startsWith("'") && rawValue.endsWith("'")) {
          return `${quote}${key}${quote}${sep}'${REDACTED_VALUE}'`
        }
        return `${quote}${key}${quote}${sep}${REDACTED_VALUE}`
      },
    )
    .replace(REDACTED_DOUBLE_BRACKET_RE, REDACTED_VALUE)
    .replace(AUTH_DOUBLE_REDACTED_RE, `$1${REDACTED_VALUE}`)
}

/**
 * Returns `true` when `text` contains any unredacted secret, credential,
 * Bearer/Basic/Digest token, JWT, known secret prefix, PEM private key, URL
 * userinfo/query string, Cookie header, or forbidden prompt/credential
 * assignment.
 *
 * Already-redacted `[REDACTED]` placeholders return `false`.
 */
export function containsForbiddenAuditSecret(text: string): boolean {
  if (containsPemPrivateKey(text)) {
    return true
  }

  JWT_TOKEN_RE.lastIndex = 0
  if (JWT_TOKEN_RE.test(text)) {
    return true
  }

  KNOWN_SECRET_PREFIX_RE.lastIndex = 0
  if (KNOWN_SECRET_PREFIX_RE.test(text)) {
    return true
  }

  if (containsSchemeUrlQuery(text)) {
    return true
  }

  PATH_QUERY_RE.lastIndex = 0
  if (PATH_QUERY_RE.test(text)) {
    return true
  }

  URL_USERINFO_CHECK_RE.lastIndex = 0
  for (let match = URL_USERINFO_CHECK_RE.exec(text); match !== null;) {
    if (match[1] !== REDACTED_VALUE) {
      return true
    }
    match = URL_USERINFO_CHECK_RE.exec(text)
  }

  BARE_QUERY_CHECK_RE.lastIndex = 0
  for (let match = BARE_QUERY_CHECK_RE.exec(text); match !== null;) {
    if (match[1] !== REDACTED_VALUE) {
      return true
    }
    match = BARE_QUERY_CHECK_RE.exec(text)
  }

  AUTH_HEADER_CHECK_RE.lastIndex = 0
  for (let match = AUTH_HEADER_CHECK_RE.exec(text); match !== null;) {
    const first = match[1] ?? ''
    const second = match[2]
    if (first === REDACTED_VALUE) {
      match = AUTH_HEADER_CHECK_RE.exec(text)
      continue
    }
    if (SAFE_AUTH_SCHEMES.has(first.toLowerCase()) && second === REDACTED_VALUE) {
      match = AUTH_HEADER_CHECK_RE.exec(text)
      continue
    }
    return true
  }

  BEARER_BASIC_DIGEST_RE.lastIndex = 0
  for (let match = BEARER_BASIC_DIGEST_RE.exec(text); match !== null;) {
    if (match[3] !== REDACTED_VALUE) {
      return true
    }
    match = BEARER_BASIC_DIGEST_RE.exec(text)
  }

  if (containsUnredactedLineScopedHeader(text)) {
    return true
  }

  KV_CANDIDATE_RE.lastIndex = 0
  for (let match = KV_CANDIDATE_RE.exec(text); match !== null;) {
    const key = match[2] ?? ''
    const rawValue = match[4] ?? ''
    if (isForbiddenAuditKey(key) && !isAlreadyRedactedValue(rawValue)) {
      const normalized = normalizeKey(key)
      if (normalized === 'authorization' && SAFE_AUTH_SCHEMES.has(rawValue.toLowerCase())) {
        const afterIndex = match.index + match[0].length
        if (SAFE_AUTH_FOLLOWED_BY_REDACTED_RE.test(text.slice(afterIndex))) {
          match = KV_CANDIDATE_RE.exec(text)
          continue
        }
      }
      return true
    }
    match = KV_CANDIDATE_RE.exec(text)
  }

  return false
}

/**
 * Rejects control characters or raw secret-bearing values inside structured
 * identifier/subject fields (`correlation_id`, `request_id`, `principal.sub`,
 * `decision_id`, `resource.id`, etc.) without echoing the rejected value.
 */
export function assertSafeAuditIdentifier(value: string, fieldPath: string): string {
  CONTROL_CHAR_RE.lastIndex = 0
  if (CONTROL_CHAR_RE.test(value)) {
    throw new AuditRedactionError(
      'forbidden_control_characters',
      fieldPath,
      'audit identifier must not contain ASCII control characters',
    )
  }
  if (containsForbiddenAuditSecret(value)) {
    throw new AuditRedactionError(
      'forbidden_secret_in_identifier',
      fieldPath,
      'audit identifier must not contain credentials, tokens, URL queries, cookies, or prompts',
    )
  }
  return value
}

/**
 * Scrubs free-form operational labels (`unavailable_dependency`,
 * `operation_id`) so dirty upstream error or URL strings cannot leak secrets
 * while still allowing degraded-mode refusal events to be recorded.
 */
export function sanitizeAuditLabel(value: string): string {
  return redactAuditText(value).trim()
}

function isPlainRecord(value: object): value is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export interface PrototypeCheckOptions {
  readonly allowDateInstances?: boolean
}

/**
 * Cycle-safe, DAG-friendly check rejecting own prototype-pollution property
 * names (`__proto__`, `constructor`, `prototype`) and non-plain object
 * prototypes on raw audit inputs.
 */
export function assertNoPrototypePollutionKeys(
  value: unknown,
  rootPath = '$',
  options: PrototypeCheckOptions = {},
): void {
  const allowDateInstances = options.allowDateInstances ?? false
  const ancestors = new WeakSet<object>()
  const verified = new WeakSet<object>()

  const walk = (node: unknown, path: string): void => {
    if (node === null || typeof node !== 'object') {
      return
    }
    if (ancestors.has(node)) {
      throw new AuditRedactionError(
        'circular_reference',
        path,
        'audit input must not contain circular object references',
      )
    }
    if (verified.has(node)) {
      return
    }

    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          walk(node[i], `${path}[${String(i)}]`)
        }
        verified.add(node)
        return
      }

      if (
        allowDateInstances &&
        node instanceof Date &&
        Object.getPrototypeOf(node) === Date.prototype
      ) {
        for (const key of Object.getOwnPropertyNames(node)) {
          if (isForbiddenPrototypeKey(key)) {
            throw new AuditRedactionError(
              'forbidden_prototype_key',
              `${path}.${key}`,
              `property name "${key}" is forbidden in audit inputs`,
            )
          }
        }
        verified.add(node)
        return
      }

      if (!isPlainRecord(node)) {
        throw new AuditRedactionError(
          'forbidden_non_plain_object',
          path,
          'audit input must contain plain data objects only',
        )
      }

      for (const key of Object.getOwnPropertyNames(node)) {
        const keyPath = `${path}.${key}`
        if (isForbiddenPrototypeKey(key)) {
          throw new AuditRedactionError(
            'forbidden_prototype_key',
            keyPath,
            `property name "${key}" is forbidden in audit inputs`,
          )
        }
        walk(node[key], keyPath)
      }
      verified.add(node)
    } finally {
      ancestors.delete(node)
    }
  }

  walk(value, rootPath)
}

/**
 * Verifies every object key and string leaf inside a candidate audit event
 * contains zero unredacted secrets, credentials, JWTs, Bearer/Basic/Digest
 * headers, PEM private keys, cookies, URL userinfo/query strings, prompt
 * assignments, or control characters.
 */
export function assertEventContainsNoSecrets(event: unknown, rootPath = '$'): void {
  const ancestors = new WeakSet<object>()
  const verified = new WeakSet<object>()

  const walk = (node: unknown, path: string): void => {
    if (typeof node === 'string') {
      CONTROL_CHAR_RE.lastIndex = 0
      if (CONTROL_CHAR_RE.test(node)) {
        throw new AuditRedactionError(
          'forbidden_control_characters',
          path,
          'audit event string must not contain ASCII control characters',
        )
      }
      if (containsForbiddenAuditSecret(node)) {
        throw new AuditRedactionError(
          'forbidden_secret_in_event',
          path,
          'audit event must not contain raw tokens, credentials, cookies, URL queries, or prompts',
        )
      }
      return
    }
    if (node === null || typeof node !== 'object') {
      return
    }
    if (ancestors.has(node)) {
      throw new AuditRedactionError(
        'circular_reference',
        path,
        'audit event must not contain circular object references',
      )
    }
    if (verified.has(node)) {
      return
    }

    ancestors.add(node)
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          walk(node[i], `${path}[${String(i)}]`)
        }
        verified.add(node)
        return
      }
      for (const key of Object.getOwnPropertyNames(node)) {
        if (isForbiddenPrototypeKey(key)) {
          throw new AuditRedactionError(
            'forbidden_prototype_key',
            `${path}.${key}`,
            `property name "${key}" is forbidden in audit events`,
          )
        }
        CONTROL_CHAR_RE.lastIndex = 0
        if (CONTROL_CHAR_RE.test(key)) {
          throw new AuditRedactionError(
            'forbidden_control_characters',
            path,
            'audit event property name must not contain ASCII control characters',
          )
        }
        if (containsForbiddenAuditSecret(key)) {
          throw new AuditRedactionError(
            'forbidden_secret_in_event',
            path,
            'audit event property name must not contain raw tokens, credentials, cookies, URL queries, or prompts',
          )
        }
        const keyPath = `${path}.${key}`
        const record = node as Record<string, unknown>
        walk(record[key], keyPath)
      }
      verified.add(node)
    } finally {
      ancestors.delete(node)
    }
  }

  walk(event, rootPath)
}

/**
 * Picks ONLY explicitly allowlisted own properties from `source`, never
 * spreading undeclared keys and never reading or assigning prototype keys.
 */
export function pickAllowlistedFields<
  T extends Record<string, unknown>,
  K extends keyof T & string,
>(source: T, allowedKeys: readonly K[]): Partial<Pick<T, K>> {
  const picked: Record<string, unknown> = {}
  for (const key of allowedKeys) {
    if (isForbiddenPrototypeKey(key)) {
      continue
    }
    if (!Object.prototype.hasOwnProperty.call(source, key)) {
      continue
    }
    const value = source[key]
    if (value !== undefined) {
      defineSafeProperty(picked, key, value)
    }
  }
  return picked as Partial<Pick<T, K>>
}

function scrubSanitizedValue(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactAuditText(value)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (seen.has(value)) {
    return '[CIRCULAR]'
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => scrubSanitizedValue(item, seen))
    }
    const out: Record<string, unknown> = {}
    for (const key of Object.getOwnPropertyNames(value)) {
      if (isForbiddenPrototypeKey(key)) {
        continue
      }
      const record = value as Record<string, unknown>
      if (isForbiddenAuditKey(key)) {
        defineSafeProperty(out, key, REDACTED_VALUE)
        continue
      }
      defineSafeProperty(out, key, scrubSanitizedValue(record[key], seen))
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/**
 * Sanitizes auxiliary diagnostic metadata before logging or error reporting by
 * layering `@secure-home/logging`'s `redactMetadata` with prototype-key
 * stripping, forbidden audit key redaction (prompts, raw household state,
 * headers, cookies), and recursive string scrubbing.
 */
export function sanitizeAuditMetadata(
  meta: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const preFiltered: Record<string, unknown> = {}
  for (const key of Object.getOwnPropertyNames(meta)) {
    if (isForbiddenPrototypeKey(key)) {
      continue
    }
    defineSafeProperty(preFiltered, key, isForbiddenAuditKey(key) ? REDACTED_VALUE : meta[key])
  }
  const loggingRedacted = redactMetadata(preFiltered)
  const seen = new WeakSet<object>()
  return scrubSanitizedValue(loggingRedacted, seen) as Record<string, unknown>
}
