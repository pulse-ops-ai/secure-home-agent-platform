export const REDACTED_VALUE = '[REDACTED]'

const SENSITIVE_KEY_FRAGMENTS: readonly string[] = [
  'authorization',
  'bearer',
  'cookie',
  'credential',
  'jwt',
  'passphrase',
  'passwd',
  'password',
  'privatekey',
  'secret',
  'session',
  'signingkey',
  'token',
  'apikey',
]

// All patterns below are strictly linear O(n): lookbehind delimiters are
// excluded from repeated body classes, and scheme-URL query stripping uses a
// single-pass indexOf('://') scanner so adversarial inputs never backtrack.
const URL_USERINFO_PATTERN = /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)([^/\s?#]+)@/gi
const PATH_QUERY_PATTERN = /(?<=^|[\s([{"'`])(\/[^\s([{"'`?#]*)\?([^\s#]+)/g
const BARE_QUERY_PATTERN = /(?<=^|[\s([{"'`])\?([A-Za-z0-9_.-]+=[^\s#]+)/g
const TRAILING_DELIMITERS = /[)"'`\]}.,;]+$/
const AUTH_HEADER_SCHEME_PATTERN =
  /\b(authorization\s*[:=]\s*)(?:(Digest)\b[^\r\n]*|([A-Za-z0-9._-]+)\s+([^\s,;'"`)\]}]+))/gi
const DIGEST_SCHEME_PATTERN = /\b(Digest)\s+(?=[A-Za-z0-9_-]+=)[^\r\n]*/gi
const BEARER_BASIC_PATTERN = /\b(Bearer|Basic)\s+([^\s,;'"`)\]}]+)/gi
const KV_CANDIDATE_PATTERN =
  /(?<![A-Za-z0-9_.-])(["']?)([A-Za-z0-9_.-]+)\1(\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;'"`)\]}]+)/g

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, '')
}

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key)
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment))
}

function preserveTrailingDelimiters(fragment: string): string {
  const match = TRAILING_DELIMITERS.exec(fragment)
  return match !== null ? match[0] : ''
}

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

function scrubSchemeUrlQueries(text: string): string {
  let outCursor = 0
  let searchCursor = 0
  let out = ''
  let changed = false

  while (searchCursor < text.length) {
    const sep = text.indexOf('://', searchCursor)
    if (sep === -1) {
      break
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
        changed = true
        const query = text.slice(bodyEnd + 1, queryEnd)
        out += text.slice(outCursor, bodyEnd)
        out += preserveTrailingDelimiters(query)
        outCursor = queryEnd
        searchCursor = queryEnd
        continue
      }
      searchCursor = queryEnd
      continue
    }

    searchCursor = Math.max(bodyEnd, bodyStart)
  }

  if (!changed) {
    return text
  }
  out += text.slice(outCursor)
  return out
}

/**
 * Scrubs URL userinfo credentials, URL/path/bare query strings, auth-scheme
 * credentials, and sensitive key-value assignments (unquoted or JSON-quoted)
 * from free-form text in linear O(n) time so synthetic or real secrets cannot
 * leak into logs or public error responses.
 */
export function redactSensitiveText(text: string): string {
  const withoutUserinfo = text.replace(URL_USERINFO_PATTERN, `$1${REDACTED_VALUE}@`)
  return scrubSchemeUrlQueries(withoutUserinfo)
    .replace(
      PATH_QUERY_PATTERN,
      (_match, base: string, query: string) => `${base}${preserveTrailingDelimiters(query)}`,
    )
    .replace(
      BARE_QUERY_PATTERN,
      (_match, query: string) => `?${REDACTED_VALUE}${preserveTrailingDelimiters(query)}`,
    )
    .replace(
      AUTH_HEADER_SCHEME_PATTERN,
      (_match, prefix: string, digestScheme: string | undefined, scheme: string | undefined) => {
        if (digestScheme !== undefined) {
          return `${prefix}${digestScheme} ${REDACTED_VALUE}`
        }
        return `${prefix}${scheme ?? ''} ${REDACTED_VALUE}`
      },
    )
    .replace(DIGEST_SCHEME_PATTERN, `$1 ${REDACTED_VALUE}`)
    .replace(BEARER_BASIC_PATTERN, `$1 ${REDACTED_VALUE}`)
    .replace(
      KV_CANDIDATE_PATTERN,
      (match, quote: string, key: string, sep: string, rawValue: string) => {
        if (!isSensitiveKey(key)) {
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
}

function defineSafeProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function redactErrorEntry(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return redactSensitiveText(value)
  }
  return redactUnknown(value, seen)
}

function redactError(error: Error, seen: WeakSet<object>): Record<string, unknown> {
  const serialized: Record<string, unknown> = {}
  defineSafeProperty(serialized, 'name', error.name)
  defineSafeProperty(serialized, 'message', redactSensitiveText(error.message))
  if (error.cause !== undefined) {
    defineSafeProperty(serialized, 'cause', redactErrorEntry(error.cause, seen))
  }
  if (error instanceof AggregateError && Array.isArray(error.errors)) {
    defineSafeProperty(
      serialized,
      'errors',
      error.errors.map((entry) => redactErrorEntry(entry, seen)),
    )
  }
  return serialized
}

function redactUrl(url: URL): string {
  // Strip userinfo credentials and query parameters so URL secrets never leak.
  return `${url.protocol}//${url.host}${url.pathname}`
}

function redactUnknown(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'bigint') {
    return value.toString()
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (seen.has(value)) {
    return '[CIRCULAR]'
  }
  seen.add(value)
  try {
    if (value instanceof Error) {
      return redactError(value, seen)
    }
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
    }
    if (value instanceof URL) {
      return redactUrl(value)
    }
    if (value instanceof RegExp) {
      return value.toString()
    }
    if (value instanceof Uint8Array) {
      return `[Binary(${String(value.byteLength)} bytes)]`
    }
    if (value instanceof Map) {
      return Array.from(value.entries(), ([entryKey, entryValue]) => [
        redactUnknown(entryKey, seen),
        typeof entryKey === 'string' && isSensitiveKey(entryKey)
          ? REDACTED_VALUE
          : redactUnknown(entryValue, seen),
      ])
    }
    if (value instanceof Set) {
      return Array.from(value.values(), (item) => redactUnknown(item, seen))
    }
    if (Array.isArray(value)) {
      return value.map((item) => redactUnknown(item, seen))
    }

    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      defineSafeProperty(
        out,
        key,
        isSensitiveKey(key) ? REDACTED_VALUE : redactUnknown(entry, seen),
      )
    }
    return out
  } finally {
    seen.delete(value)
  }
}

export function redactMetadata(meta: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const seen = new WeakSet<object>()
  seen.add(meta)
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(meta)) {
    defineSafeProperty(out, key, isSensitiveKey(key) ? REDACTED_VALUE : redactUnknown(value, seen))
  }
  return out
}
