/**
 * Opt-in `0400` file-backed Home Assistant credential provider implementing
 * `HomeAssistantTokenProvider` (Stage B voice vertical slice).
 *
 * Security invariants:
 * - Never reads ambient `process.env`.
 * - Rejects symlinks (`lstatSync` + `O_NOFOLLOW`), non-regular files, and any
 *   file with group or world permission bits (`(mode & 0o077) !== 0`) fail-closed.
 * - Re-checks `fstatSync(fd)` on the opened file descriptor to close TOCTOU
 *   symlink/permission races.
 * - Strips strictly a single trailing `\r?\n`, validates non-empty and free of
 *   control characters, and caches inside a frozen opaque
 *   `HomeAssistantCredentialBox`.
 * - Supports explicit `reload()` for secret rotation; any reload failure clears
 *   the cached credential box (fail-closed) without leaking credential bytes.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { REDACTED_VALUE } from '@secure-home/logging'

import {
  assertValidAccessToken,
  HomeAssistantConfigurationError,
  HomeAssistantCredentialBox,
  sanitizeHomeAssistantText,
  type HomeAssistantTokenProvider,
} from './credential.js'

const NODE_INSPECT_CUSTOM = Symbol.for('nodejs.util.inspect.custom')
const DEFAULT_MAX_CREDENTIAL_FILE_BYTES = 4_096
const MIN_MAX_CREDENTIAL_FILE_BYTES = 64
const MAX_MAX_CREDENTIAL_FILE_BYTES = 65_536
const PATH_FORBIDDEN_CHAR_RE = /[\0\r\n]/
const ANY_ASCII_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

export interface FileHomeAssistantTokenProviderOptions {
  /** Absolute or relative path to the owner-only (`0400` / `0600`) credential file. */
  readonly filePath: string
  /** Optional upper bound on credential file bytes (default: 4096). */
  readonly maxBytes?: number
}

function validateFilePath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') {
    throw new HomeAssistantConfigurationError([
      { path: 'filePath', message: 'credential filePath must be a non-empty string' },
    ])
  }
  const trimmed = rawPath.trim()
  if (trimmed.length === 0 || PATH_FORBIDDEN_CHAR_RE.test(rawPath)) {
    throw new HomeAssistantConfigurationError([
      {
        path: 'filePath',
        message: 'credential filePath must be non-empty and free of NUL or newline characters',
      },
    ])
  }
  return trimmed
}

function validateMaxBytes(rawMaxBytes: unknown): number {
  if (rawMaxBytes === undefined) {
    return DEFAULT_MAX_CREDENTIAL_FILE_BYTES
  }
  if (
    typeof rawMaxBytes !== 'number' ||
    !Number.isSafeInteger(rawMaxBytes) ||
    rawMaxBytes < MIN_MAX_CREDENTIAL_FILE_BYTES ||
    rawMaxBytes > MAX_MAX_CREDENTIAL_FILE_BYTES
  ) {
    throw new HomeAssistantConfigurationError([
      {
        path: 'maxBytes',
        message: `maxBytes must be an integer between ${String(MIN_MAX_CREDENTIAL_FILE_BYTES)} and ${String(MAX_MAX_CREDENTIAL_FILE_BYTES)}`,
      },
    ])
  }
  return rawMaxBytes
}

function stripSingleTrailingNewline(raw: string): string {
  if (raw.endsWith('\r\n')) {
    return raw.slice(0, -2)
  }
  if (raw.endsWith('\n')) {
    return raw.slice(0, -1)
  }
  return raw
}

function formatOctalMode(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, '0')}`
}

/**
 * Opt-in POSIX file-backed Home Assistant token provider for Stage B secret
 * file mounts (`0400` / `0600`). Never instantiated by default bootstrap.
 */
export class FileHomeAssistantTokenProvider implements HomeAssistantTokenProvider {
  readonly #filePath: string
  readonly #maxBytes: number
  #box: HomeAssistantCredentialBox | undefined

  public constructor(options: FileHomeAssistantTokenProviderOptions) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new HomeAssistantConfigurationError([
        { path: 'options', message: 'FileHomeAssistantTokenProvider options must be an object' },
      ])
    }
    this.#filePath = validateFilePath(options.filePath)
    this.#maxBytes = validateMaxBytes(options.maxBytes)
    this.reload()
    Object.freeze(this)
  }

  /**
   * Reloads the credential from disk, re-verifying non-symlink regular file
   * status and owner-only (`(mode & 0o077) === 0`) POSIX permissions.
   *
   * Fails closed on any error by clearing the cached credential box before
   * throwing a sanitized `HomeAssistantConfigurationError` with zero token bytes.
   */
  public reload(): void {
    // Fail closed immediately so a failed rotation never leaves a stale token active.
    this.#box = undefined

    let preStat: ReturnType<typeof lstatSync>
    try {
      preStat = lstatSync(this.#filePath)
    } catch (error: unknown) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : 'READ_ERROR'
      throw new HomeAssistantConfigurationError([
        {
          path: 'credentialFile',
          message: sanitizeHomeAssistantText(`unable to inspect credential file (${code})`),
        },
      ])
    }

    if (preStat.isSymbolicLink()) {
      throw new HomeAssistantConfigurationError([
        { path: 'credentialFile', message: 'credential file must not be a symbolic link' },
      ])
    }
    if (!preStat.isFile()) {
      throw new HomeAssistantConfigurationError([
        { path: 'credentialFile', message: 'credential file must be a regular file' },
      ])
    }
    if ((preStat.mode & 0o077) !== 0) {
      throw new HomeAssistantConfigurationError([
        {
          path: 'credentialFile',
          message: `credential file must not be group- or world-accessible (expected mode 0400 or 0600, got ${formatOctalMode(preStat.mode)})`,
        },
      ])
    }
    if (preStat.size <= 0 || preStat.size > this.#maxBytes) {
      throw new HomeAssistantConfigurationError([
        {
          path: 'credentialFile',
          message: `credential file size must be between 1 and ${String(this.#maxBytes)} bytes`,
        },
      ])
    }

    const openFlags =
      constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0) |
      (typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0)

    let fd: number | undefined
    let buf: Buffer | undefined
    let rawUtf8: string
    try {
      fd = openSync(this.#filePath, openFlags)
      const fdStat = fstatSync(fd)
      if (!fdStat.isFile()) {
        throw new HomeAssistantConfigurationError([
          { path: 'credentialFile', message: 'opened credential descriptor is not a regular file' },
        ])
      }
      if ((fdStat.mode & 0o077) !== 0) {
        throw new HomeAssistantConfigurationError([
          {
            path: 'credentialFile',
            message: `credential file must not be group- or world-accessible (got ${formatOctalMode(fdStat.mode)})`,
          },
        ])
      }
      if (fdStat.size <= 0 || fdStat.size > this.#maxBytes) {
        throw new HomeAssistantConfigurationError([
          {
            path: 'credentialFile',
            message: `credential file size must be between 1 and ${String(this.#maxBytes)} bytes`,
          },
        ])
      }

      buf = Buffer.alloc(this.#maxBytes + 1)
      let totalBytes = 0
      while (totalBytes < buf.length) {
        const bytesRead = readSync(fd, buf, totalBytes, buf.length - totalBytes, null)
        if (bytesRead === 0) {
          break
        }
        totalBytes += bytesRead
      }
      if (totalBytes <= 0 || totalBytes > this.#maxBytes) {
        throw new HomeAssistantConfigurationError([
          {
            path: 'credentialFile',
            message: `credential file content must be between 1 and ${String(this.#maxBytes)} bytes`,
          },
        ])
      }
      rawUtf8 = buf.subarray(0, totalBytes).toString('utf8')
    } catch (error: unknown) {
      if (error instanceof HomeAssistantConfigurationError) {
        throw error
      }
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : 'READ_ERROR'
      throw new HomeAssistantConfigurationError([
        {
          path: 'credentialFile',
          message: sanitizeHomeAssistantText(`unable to read credential file (${code})`),
        },
      ])
    } finally {
      if (buf !== undefined) {
        buf.fill(0)
      }
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch {
          // Ignore close errors after read completion.
        }
      }
    }

    const stripped = stripSingleTrailingNewline(rawUtf8)
    if (ANY_ASCII_CONTROL_CHAR_RE.test(stripped)) {
      throw new HomeAssistantConfigurationError([
        { path: 'credential', message: 'access token must not contain control characters' },
      ])
    }

    const validated = assertValidAccessToken(stripped)
    this.#box = new HomeAssistantCredentialBox(validated)
  }

  public getAccessToken(): string {
    if (this.#box === undefined) {
      throw new HomeAssistantConfigurationError([
        { path: 'credentialFile', message: 'no validated Home Assistant credential is loaded' },
      ])
    }
    return this.#box.getAccessToken()
  }

  public toString(): string {
    return REDACTED_VALUE
  }

  public toJSON(): string {
    return REDACTED_VALUE
  }

  public [Symbol.toPrimitive](): string {
    return REDACTED_VALUE
  }

  public [NODE_INSPECT_CUSTOM](): string {
    return `FileHomeAssistantTokenProvider(${REDACTED_VALUE})`
  }
}
