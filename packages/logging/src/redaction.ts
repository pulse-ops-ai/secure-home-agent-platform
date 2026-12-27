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

const URL_USERINFO_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi
const URL_OR_PATH_QUERY_PATTERN = /((?:[a-z][a-z0-9+.-]*:\/\/[^\s?#]+|\/[^\s?#]*))\?[^\s#'"`)\]]+/g
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic|Digest)\s+[A-Za-z0-9._~+/=-]+/gi
const SENSITIVE_KV_PATTERN =
  /\b([A-Za-z0-9_.-]*(?:authorization|bearer|cookie|credential|jwt|passphrase|passwd|password|private[_-]?key|secret|session|signing[_-]?key|token|api[_-]?key)[A-Za-z0-9_.-]*)(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;'"`)\]]+)/gi

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, '')
}

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key)
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment))
}

/**
 * Scrubs URL userinfo credentials, URL/path query strings, auth-scheme tokens,
 * and sensitive key-value assignments from free-form text (such as `Error.message`
 * or exception-derived HTTP error details) so synthetic or real secrets cannot
 * leak into logs or public error responses.
 */
export function redactSensitiveText(text: string): string {
  return text
    .replace(URL_USERINFO_PATTERN, `$1${REDACTED_VALUE}@`)
    .replace(URL_OR_PATH_QUERY_PATTERN, '$1')
    .replace(AUTH_SCHEME_PATTERN, `$1 ${REDACTED_VALUE}`)
    .replace(SENSITIVE_KV_PATTERN, `$1$2${REDACTED_VALUE}`)
}

function defineSafeProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function redactError(error: Error, seen: WeakSet<object>): Record<string, unknown> {
  const serialized: Record<string, unknown> = {}
  defineSafeProperty(serialized, 'name', error.name)
  defineSafeProperty(serialized, 'message', redactSensitiveText(error.message))
  if (error.cause !== undefined) {
    defineSafeProperty(serialized, 'cause', redactUnknown(error.cause, seen))
  }
  if (error instanceof AggregateError && Array.isArray(error.errors)) {
    defineSafeProperty(
      serialized,
      'errors',
      error.errors.map((entry) => redactUnknown(entry, seen)),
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
