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
  it('loads valid 0400 and 0600 files, strips strictly one trailing newline, and keeps values opaque', () => {
    const dir = makeTempDir()
    const val400 = makeSyntheticHaValue('mode400')
    const file400 = join(dir, 'ha-cred-400')
    writeFileSync(file400, `${val400}\n`, { mode: 0o400 })
    chmodSync(file400, 0o400)

    const provider400 = new FileHomeAssistantTokenProvider({ filePath: file400 })
    expect(provider400.getAccessToken()).toBe(val400)
    expect(Object.isFrozen(provider400)).toBe(true)
    expect(String(provider400)).toBe(REDACTED_VALUE)
    expect(JSON.stringify(provider400)).toBe(JSON.stringify(REDACTED_VALUE))
    expect(inspect(provider400)).not.toContain(val400)
    expect(Object.keys(provider400)).toEqual([])

    const config = parseReadOnlyHomeAssistantConfig({
      url: 'ws://127.0.0.1:8123/api/websocket',
      credential: provider400,
    })
    expect(config.credential.getAccessToken()).toBe(val400)
    expect(inspect(config)).not.toContain(val400)

    const val600 = makeSyntheticHaValue('mode600')
    const file600 = join(dir, 'ha-cred-600')
    writeFileSync(file600, `${val600}\r\n`, { mode: 0o600 })
    chmodSync(file600, 0o600)

    const provider600 = new FileHomeAssistantTokenProvider({ filePath: file600 })
    expect(provider600.getAccessToken()).toBe(val600)
  })

  it('rejects group- or world-readable permissions (0644, 0440, 0404) fail-closed without leaking content', () => {
    const dir = makeTempDir()
    for (const badMode of [0o644, 0o440, 0o404, 0o640, 0o604]) {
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
      expect(caught).toBeInstanceOf(HomeAssistantConfigurationError)
      const message = caught instanceof Error ? caught.message : String(caught)
      expect(message).toContain('group- or world-accessible')
      expect(message).not.toContain(secretVal)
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

  it('supports explicit reload() rotation and fails closed if rotated file becomes invalid', () => {
    const dir = makeTempDir()
    const filePath = join(dir, 'rotatable-cred')
    const firstVal = makeSyntheticHaValue('v1')
    const secondVal = makeSyntheticHaValue('v2')

    writeFileSync(filePath, `${firstVal}\n`, { mode: 0o600 })
    chmodSync(filePath, 0o600)

    const provider = new FileHomeAssistantTokenProvider({ filePath })
    expect(provider.getAccessToken()).toBe(firstVal)

    writeFileSync(filePath, `${secondVal}\n`, { mode: 0o600 })
    chmodSync(filePath, 0o400)
    provider.reload()
    expect(provider.getAccessToken()).toBe(secondVal)

    chmodSync(filePath, 0o644)
    let reloadErr: unknown
    try {
      provider.reload()
    } catch (error: unknown) {
      reloadErr = error
    }
    expect(reloadErr).toBeInstanceOf(HomeAssistantConfigurationError)
    expect((reloadErr as Error).message).not.toContain(firstVal)
    expect((reloadErr as Error).message).not.toContain(secondVal)
    expect(() => provider.getAccessToken()).toThrow(/no validated Home Assistant credential/)

    chmodSync(filePath, 0o400)
    provider.reload()
    expect(provider.getAccessToken()).toBe(secondVal)
  })
})
