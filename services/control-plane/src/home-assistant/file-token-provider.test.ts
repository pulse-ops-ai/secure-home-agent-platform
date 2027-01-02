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

    // Integrates cleanly with parseReadOnlyHomeAssistantConfig without leaking
    const config = parseReadOnlyHomeAssistantConfig({
      url: 'ws://127.0.0.1:8123/api/websocket',
      credential: provider400,
    })
    expect(config.credential.getAccessToken()).toBe(val400)
    expect(inspect(config)).not.toContain(val400)

    // Supports CRLF single trailing newline and mode 0600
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

  it('rejects symlinks, directories, missing files, empty/whitespace files, and embedded control characters', () => {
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

    // Multiple newlines (embedded newline control char) rejected without leaking secret
    const multiLineVal = makeSyntheticHaValue('multiline')
    const multiLinePath = join(dir, 'multiline-cred')
    writeFileSync(multiLinePath, `${multiLineVal}\n\n`, { mode: 0o400 })
    chmodSync(multiLinePath, 0o400)
    let caughtMulti: unknown
    try {
      new FileHomeAssistantTokenProvider({ filePath: multiLinePath })
    } catch (error: unknown) {
      caughtMulti = error
    }
    expect(caughtMulti).toBeInstanceOf(HomeAssistantConfigurationError)
    expect((caughtMulti as Error).message).toContain('control characters')
    expect((caughtMulti as Error).message).not.toContain(multiLineVal)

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

    // Rotate in place cleanly
    writeFileSync(filePath, `${secondVal}\n`, { mode: 0o600 })
    chmodSync(filePath, 0o400)
    provider.reload()
    expect(provider.getAccessToken()).toBe(secondVal)

    // Compromise file permissions -> reload fails closed AND clears cached credential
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

    // Restore 0400 -> reload recovers cleanly
    chmodSync(filePath, 0o400)
    provider.reload()
    expect(provider.getAccessToken()).toBe(secondVal)
  })
})
