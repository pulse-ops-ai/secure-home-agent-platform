import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { REDACTED_VALUE } from '@secure-home/logging'
import { afterEach, describe, expect, it } from 'vitest'

import {
  FileHomeAssistantTokenProvider,
  HomeAssistantConfigurationError,
  parseReadOnlyHomeAssistantConfig,
} from './index.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ha-file-token-test-'))
  tempDirs.push(dir)
  return dir
}

function makeSyntheticHaValue(label: string): string {
  return `synth-ha-${label}-${randomBytes(16).toString('hex')}`
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('FileHomeAssistantTokenProvider', () => {
  it('loads valid exact-0400 service-owned files, strips strictly one trailing newline (LF or CRLF), and keeps values opaque', () => {
    const dir = makeTempDir()
    const valLf = makeSyntheticHaValue('mode400-lf')
    const fileLf = join(dir, 'ha-cred-400-lf')
    writeFileSync(fileLf, `${valLf}\n`, { mode: 0o400 })
    chmodSync(fileLf, 0o400)

    const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined
    const currentGid = typeof process.getgid === 'function' ? process.getgid() : undefined

    const providerLf = new FileHomeAssistantTokenProvider({
      filePath: fileLf,
      ...(currentUid !== undefined ? { expectedUid: currentUid } : {}),
      ...(currentGid !== undefined ? { expectedGid: currentGid } : {}),
    })
    expect(providerLf.getAccessToken()).toBe(valLf)
    expect(Object.isFrozen(providerLf)).toBe(true)
    expect(String(providerLf)).toBe(REDACTED_VALUE)
    expect(JSON.stringify(providerLf)).toBe(JSON.stringify(REDACTED_VALUE))
    expect(inspect(providerLf)).not.toContain(valLf)
    expect(Object.keys(providerLf)).toEqual([])

    const config = parseReadOnlyHomeAssistantConfig({
      url: 'ws://127.0.0.1:8123/api/websocket',
      credential: providerLf,
    })
    expect(config.credential.getAccessToken()).toBe(valLf)
    expect(inspect(config)).not.toContain(valLf)

    // Supports CRLF single trailing newline on exact 0400 file
    const valCrlf = makeSyntheticHaValue('mode400-crlf')
    const fileCrlf = join(dir, 'ha-cred-400-crlf')
    writeFileSync(fileCrlf, `${valCrlf}\r\n`, { mode: 0o400 })
    chmodSync(fileCrlf, 0o400)

    const providerCrlf = new FileHomeAssistantTokenProvider({ filePath: fileCrlf })
    expect(providerCrlf.getAccessToken()).toBe(valCrlf)
  })

  it('rejects any mode other than exact 0400 (0600, 0500, 0700, 0440, 0404, 0644) and mismatched owner UID or group GID fail-closed without leaking content', () => {
    const dir = makeTempDir()
    for (const badMode of [0o600, 0o500, 0o700, 0o440, 0o404, 0o644, 0o640, 0o604]) {
      const secretVal = makeSyntheticHaValue(`mode-${badMode.toString(8)}`)
      const filePath = join(dir, `cred-${badMode.toString(8)}`)
      writeFileSync(filePath, `${secretVal}\n`, { mode: 0o600 })
      chmodSync(filePath, badMode)

      let caught: unknown
      try {
        new FileHomeAssistantTokenProvider({ filePath })
      } catch (error: unknown) {
        caught = error
      }
      expect(caught, `mode 0${badMode.toString(8)}`).toBeInstanceOf(HomeAssistantConfigurationError)
      const message = caught instanceof Error ? caught.message : String(caught)
      expect(message, `mode 0${badMode.toString(8)}`).toContain('exact POSIX mode 0400')
      expect(message, `mode 0${badMode.toString(8)}`).not.toContain(secretVal)
    }

    // Wrong owner UID and wrong group GID rejected fail-closed (Proposed ADR-0025 §3.1)
    if (typeof process.getuid === 'function' && typeof process.getgid === 'function') {
      const ownerSecret = makeSyntheticHaValue('ownership')
      const ownedFile = join(dir, 'cred-owned-400')
      writeFileSync(ownedFile, `${ownerSecret}\n`, { mode: 0o400 })
      chmodSync(ownedFile, 0o400)

      let wrongUidErr: unknown
      try {
        new FileHomeAssistantTokenProvider({
          filePath: ownedFile,
          expectedUid: process.getuid() + 1,
        })
      } catch (error: unknown) {
        wrongUidErr = error
      }
      expect(wrongUidErr).toBeInstanceOf(HomeAssistantConfigurationError)
      expect((wrongUidErr as Error).message).toContain('owner UID does not match')
      expect((wrongUidErr as Error).message).not.toContain(ownerSecret)

      let wrongGidErr: unknown
      try {
        new FileHomeAssistantTokenProvider({
          filePath: ownedFile,
          expectedGid: process.getgid() + 1,
        })
      } catch (error: unknown) {
        wrongGidErr = error
      }
      expect(wrongGidErr).toBeInstanceOf(HomeAssistantConfigurationError)
      expect((wrongGidErr as Error).message).toContain('group GID does not match')
      expect((wrongGidErr as Error).message).not.toContain(ownerSecret)
    }
  })

  it('rejects symlinks, directories, FIFOs without blocking, oversized files, missing/empty files, and embedded control chars', () => {
    const dir = makeTempDir()
    const targetPath = join(dir, 'real-cred')
    const realVal = makeSyntheticHaValue('real')
    writeFileSync(targetPath, `${realVal}\n`, { mode: 0o400 })
    chmodSync(targetPath, 0o400)

    // Symlink rejected even when target is 0400
    const linkPath = join(dir, 'symlink-cred')
    symlinkSync(targetPath, linkPath)
    expect(() => new FileHomeAssistantTokenProvider({ filePath: linkPath })).toThrow(
      /symbolic link/,
    )

    // Directory rejected
    const subDir = join(dir, 'cred-dir')
    mkdirSync(subDir, { mode: 0o700 })
    chmodSync(subDir, 0o700)
    expect(() => new FileHomeAssistantTokenProvider({ filePath: subDir })).toThrow(/regular file/)

    // FIFO (named pipe) rejected immediately without blocking the event loop
    const fifoPath = join(dir, 'cred-fifo')
    execFileSync('mkfifo', ['-m', '0400', fifoPath])
    const startMs = Date.now()
    expect(() => new FileHomeAssistantTokenProvider({ filePath: fifoPath })).toThrow(/regular file/)
    expect(Date.now() - startMs).toBeLessThan(500)

    // Oversized file (> maxBytes) rejected without leaking content
    const oversizedVal = `${makeSyntheticHaValue('oversized')}${'x'.repeat(128)}`
    const oversizedPath = join(dir, 'oversized-cred')
    writeFileSync(oversizedPath, oversizedVal, { mode: 0o400 })
    chmodSync(oversizedPath, 0o400)
    let caughtOversized: unknown
    try {
      new FileHomeAssistantTokenProvider({ filePath: oversizedPath, maxBytes: 64 })
    } catch (error: unknown) {
      caughtOversized = error
    }
    expect(caughtOversized).toBeInstanceOf(HomeAssistantConfigurationError)
    expect((caughtOversized as Error).message).toContain('between 1 and 64 bytes')
    expect((caughtOversized as Error).message).not.toContain(oversizedVal)

    // Missing file rejected
    expect(
      () => new FileHomeAssistantTokenProvider({ filePath: join(dir, 'does-not-exist') }),
    ).toThrow(HomeAssistantConfigurationError)

    // Empty file rejected
    const emptyPath = join(dir, 'empty-cred')
    writeFileSync(emptyPath, '', { mode: 0o400 })
    chmodSync(emptyPath, 0o400)
    expect(() => new FileHomeAssistantTokenProvider({ filePath: emptyPath })).toThrow(
      HomeAssistantConfigurationError,
    )

    // Whitespace-only file rejected
    const wsPath = join(dir, 'ws-cred')
    writeFileSync(wsPath, '   \n', { mode: 0o400 })
    chmodSync(wsPath, 0o400)
    expect(() => new FileHomeAssistantTokenProvider({ filePath: wsPath })).toThrow(
      /empty or whitespace/,
    )

    // Embedded \r, \0, \t, and double-\n control characters rejected without leaking secret
    const controlVariants: ReadonlyArray<{ readonly name: string; readonly suffix: string }> = [
      { name: 'multiline', suffix: '\n\n' },
      { name: 'embedded-cr', suffix: '\rpart2' },
      { name: 'embedded-nul', suffix: '\0part2' },
      { name: 'embedded-tab', suffix: '\tpart2' },
    ]
    for (const variant of controlVariants) {
      const val = makeSyntheticHaValue(variant.name)
      const filePath = join(dir, `ctrl-${variant.name}`)
      writeFileSync(filePath, `${val}${variant.suffix}`, { mode: 0o400 })
      chmodSync(filePath, 0o400)
      let caught: unknown
      try {
        new FileHomeAssistantTokenProvider({ filePath })
      } catch (error: unknown) {
        caught = error
      }
      expect(caught, variant.name).toBeInstanceOf(HomeAssistantConfigurationError)
      expect((caught as Error).message, variant.name).toContain('control characters')
      expect((caught as Error).message, variant.name).not.toContain(val)
    }

    // Empty filePath rejected
    expect(() => new FileHomeAssistantTokenProvider({ filePath: '   ' })).toThrow(
      HomeAssistantConfigurationError,
    )
  })

  it('supports explicit reload() rotation under exact 0400 mode and fails closed if rotated file becomes writable or invalid', () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'rotatable-cred')
    const firstVal = makeSyntheticHaValue('v1')
    const secondVal = makeSyntheticHaValue('v2')

    writeFileSync(filePath, `${firstVal}\n`, { mode: 0o400 })
    chmodSync(filePath, 0o400)

    const provider = new FileHomeAssistantTokenProvider({ filePath })
    expect(provider.getAccessToken()).toBe(firstVal)

    // Rotate cleanly: chmod 0600 -> write -> restore exact 0400 -> reload()
    chmodSync(filePath, 0o600)
    writeFileSync(filePath, `${secondVal}\n`, { mode: 0o600 })
    chmodSync(filePath, 0o400)
    provider.reload()
    expect(provider.getAccessToken()).toBe(secondVal)

    // Leaving file writable (0600) fails closed on reload() AND clears cached credential
    chmodSync(filePath, 0o600)
    let reloadErr: unknown
    try {
      provider.reload()
    } catch (error: unknown) {
      reloadErr = error
    }
    expect(reloadErr).toBeInstanceOf(HomeAssistantConfigurationError)
    expect((reloadErr as Error).message).toContain('exact POSIX mode 0400')
    expect((reloadErr as Error).message).not.toContain(firstVal)
    expect((reloadErr as Error).message).not.toContain(secondVal)
    expect(() => provider.getAccessToken()).toThrow(/no validated Home Assistant credential/)

    // Restore exact 0400 -> reload recovers cleanly
    chmodSync(filePath, 0o400)
    provider.reload()
    expect(provider.getAccessToken()).toBe(secondVal)
  })
})
