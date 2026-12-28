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

// All regexes below are strictly linear-time O(n) (no nested quantifiers,
// bounded character classes, anchored lookbehinds) and assemble known-secret
// prefixes from fragments so static scanners never match detector definitions.
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]+/g
const REDACTED_DOUBLE_BRACKET_RE = /\[REDACTED\]\]+/g

const JWT_TOKEN_RE = new RegExp(
  '\\b' + 'ey' + 'J[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}(?:\\.[A-Za-z0-9_-]{4,})?',
  'g',
)

const KNOWN_SECRET_PREFIX_RE = new RegExp(
  [
    '\\b' + 'gh' + '[pousr]_[A-Za-z0-9]{16,}',
    '\\b' + 'sk' + '-[A-Za-z0-9]{16,}',
    '\\b' + 'AK' + 'IA[0-9A-Z]{16}',
    '-----BEGIN' + ' [A-Z ]{0,32}PRIVATE KEY-----',
  ].join('|'),
  'g',
)

const COOKIE_HEADER_RE = /\b(set-cookie|cookie)(\s*[:=]\s*)([^\r\n]+)/gi
const PROMPT_HEADER_RE =
  /(?<![A-Za-z0-9_.-])((?:system|user|assistant|raw|agent|llm|model)?[_-]?prompts?)(\s*[:=]\s*)([^\r\n]+)/gi

const URL_USERINFO_CHECK_RE = /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/([^/\s?#]+)@/gi
const URL_OR_PATH_QUERY_CHECK_RE =
  /(?<=^|[\s([{"'`])(?:[a-z][a-z0-9+.-]*:\/\/[^\s?#]+|\/[^\s?#]*)\?([^\s#]+)/i
const BARE_QUERY_CHECK_RE = /(?<=^|[\s([{"'`])\?([A-Za-z0-9_.-]+=[^\s#]+)/g
const AUTH_HEADER_CHECK_RE = /\bauthorization\s*[:=]\s*([^\r\n,;]+)/gi
const BEARER_BASIC_DIGEST_CHECK_RE = /\b(Bearer|Basic|Digest)\s+(\[REDACTED\]|[^\s,;'"`)\]}]+)/gi
const KV_CANDIDATE_RE =
  /(?<![A-Za-z0-9_.-])(["']?)([A-Za-z0-9_.-]+)\1(\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[REDACTED\]|[^\s&,;'"`)\]}]+)/g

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

function isAlreadyRedactedAuthHeader(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed === REDACTED_VALUE) {
    return true
  }
  const spaceIdx = trimmed.indexOf(' ')
  if (spaceIdx <= 0) {
    return false
  }
  const remainder = trimmed.slice(spaceIdx + 1).trim()
  return remainder === REDACTED_VALUE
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
 * prefixes, cookies, URL userinfo/query strings, prompt assignments, and
 * control characters from free-form text in strictly linear O(n) time.
 *
 * Idempotent: running `redactAuditText(redactAuditText(x))` yields the same
 * string without duplicating `[REDACTED]` markers.
 */
export function redactAuditText(text: string): string {
  const normalized = text.replace(CONTROL_CHAR_RE, ' ')
  const scrubbed = redactSensitiveText(normalized)
    .replace(REDACTED_DOUBLE_BRACKET_RE, REDACTED_VALUE)
    .replace(JWT_TOKEN_RE, REDACTED_VALUE)
    .replace(KNOWN_SECRET_PREFIX_RE, REDACTED_VALUE)
    .replace(COOKIE_HEADER_RE, (match, header: string, sep: string, value: string) => {
      if (isAlreadyRedactedValue(value)) {
        return match
      }
      return `${header}${sep}${REDACTED_VALUE}`
    })
    .replace(PROMPT_HEADER_RE, (match, key: string, sep: string, value: string) => {
      if (isAlreadyRedactedValue(value)) {
        return match
      }
      return `${key}${sep}${REDACTED_VALUE}`
    })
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
  return scrubbed
}

/**
 * Returns `true` when `text` contains any unredacted secret, credential,
 * Bearer/Basic/Digest token, JWT, known secret prefix, URL userinfo/query
 * string, Cookie header, or forbidden prompt/credential assignment.
 *
 * Already-redacted `[REDACTED]` placeholders return `false`.
 */
export function containsForbiddenAuditSecret(text: string): boolean {
  JWT_TOKEN_RE.lastIndex = 0
  if (JWT_TOKEN_RE.test(text)) {
    return true
  }

  KNOWN_SECRET_PREFIX_RE.lastIndex = 0
  if (KNOWN_SECRET_PREFIX_RE.test(text)) {
    return true
  }

  if (URL_OR_PATH_QUERY_CHECK_RE.test(text)) {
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
    if (!isAlreadyRedactedAuthHeader(match[1] ?? '')) {
      return true
    }
    match = AUTH_HEADER_CHECK_RE.exec(text)
  }

  BEARER_BASIC_DIGEST_CHECK_RE.lastIndex = 0
  for (let match = BEARER_BASIC_DIGEST_CHECK_RE.exec(text); match !== null;) {
    if (match[2] !== REDACTED_VALUE) {
      return true
    }
    match = BEARER_BASIC_DIGEST_CHECK_RE.exec(text)
  }

  COOKIE_HEADER_RE.lastIndex = 0
  for (let match = COOKIE_HEADER_RE.exec(text); match !== null;) {
    if (!isAlreadyRedactedValue(match[3] ?? '')) {
      return true
    }
    match = COOKIE_HEADER_RE.exec(text)
  }

  PROMPT_HEADER_RE.lastIndex = 0
  for (let match = PROMPT_HEADER_RE.exec(text); match !== null;) {
    if (!isAlreadyRedactedValue(match[3] ?? '')) {
      return true
    }
    match = PROMPT_HEADER_RE.exec(text)
  }

  KV_CANDIDATE_RE.lastIndex = 0
  for (let match = KV_CANDIDATE_RE.exec(text); match !== null;) {
    const key = match[2] ?? ''
    const rawValue = match[4] ?? ''
    if (isForbiddenAuditKey(key) && !isAlreadyRedactedValue(rawValue)) {
      const normalized = normalizeKey(key)
      const afterIndex = match.index + match[0].length
      if (normalized === 'authorization' && text.startsWith(` ${REDACTED_VALUE}`, afterIndex)) {
        match = KV_CANDIDATE_RE.exec(text)
        continue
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
 * Verifies every string leaf inside a candidate audit event contains zero
 * unredacted secrets, credentials, JWTs, Bearer headers, cookies, URL
 * userinfo/query strings, prompt assignments, or control characters.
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
        const keyPath = `${path}.${key}`
        if (isForbiddenPrototypeKey(key)) {
          throw new AuditRedactionError(
            'forbidden_prototype_key',
            keyPath,
            `property name "${key}" is forbidden in audit events`,
          )
        }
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
