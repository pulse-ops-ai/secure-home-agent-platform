import { type Dirent, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { parseControlPlaneConfig } from './config/index.js'
import { UnconfiguredEnergyTelemetryBoundary } from './energy-api/index.js'
import { UnconfiguredHouseholdStateBoundary } from './household-state/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(here, '..')
const repoRoot = resolve(packageRoot, '..', '..')
const srcRoot = join(packageRoot, 'src')
const haSrcRoot = join(srcRoot, 'home-assistant')
const gridwiseSrcRoot = join(srcRoot, 'gridwise')

function productionFiles(rootDir = srcRoot): readonly string[] {
  const files: string[] = []
  for (const entry of readdirSync(rootDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.spec.ts')) continue
    files.push(join(entry.parentPath, entry.name))
  }
  return files
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}

describe('control-plane architectural boundaries (issue #26 & issue #29)', () => {
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }

  it('uses only catalog: and workspace:* dependency protocols and never pins fastify directly', () => {
    const deps = manifest.dependencies ?? {}
    expect(Object.keys(deps)).not.toContain('fastify')
    for (const [name, spec] of Object.entries(deps)) {
      const expected = name.startsWith('@secure-home/') ? 'workspace:*' : 'catalog:'
      expect(spec, `${name} must use ${expected}`).toBe(expected)
    }
  })

  it('declares no third-party Home Assistant, ws, OpenFGA, persistence ORM/driver, or runner-control dependencies', () => {
    const allDeps = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ]
    const forbidden = [
      'home-assistant',
      'hass',
      'openfga',
      'pg',
      'postgres',
      'prisma',
      'drizzle',
      'typeorm',
      'kysely',
      'sequelize',
      'mongoose',
      'sqlite',
      'dockerode',
      '@secure-home/runner-control',
      '@secure-home/runner-core',
    ]
    for (const dep of allDeps) {
      expect(dep, 'must use built-in Node 24 WebSocket rather than external ws package').not.toBe(
        'ws',
      )
      for (const blocked of forbidden) {
        expect(dep.includes(blocked), `forbidden dependency: ${dep}`).toBe(false)
      }
    }
  })

  it('contains no console.* calls or dynamic require/eval in production source', () => {
    for (const file of productionFiles()) {
      const code = stripComments(readFileSync(file, 'utf8'))
      expect(/\bconsole\./.test(code), `${file} must use structured logging, not console`).toBe(
        false,
      )
      expect(/\beval\s*\(/.test(code), `${file} must not call eval`).toBe(false)
      expect(/\bnew\s+Function\b/.test(code), `${file} must not use new Function`).toBe(false)
    }
  })

  it('isolates raw Home Assistant WebSocket protocol internals strictly inside src/home-assistant/ (issue #29)', () => {
    for (const file of productionFiles()) {
      const rel = relative(srcRoot, file).replace(/\\/g, '/')
      if (rel.startsWith('home-assistant/')) {
        continue
      }
      const code = stripComments(readFileSync(file, 'utf8'))
      expect(
        /home-assistant\/protocol/.test(code),
        `${rel} must not import raw Home Assistant protocol internals`,
      ).toBe(false)
      expect(
        /\bnew\s+WebSocket\b/.test(code),
        `${rel} must not construct raw Home Assistant WebSocket connections outside src/home-assistant/`,
      ).toBe(false)
    }
  })

  it('keeps the home-assistant and household-state modules free of actuation command builders in production source (issue #29 & issue #31)', () => {
    for (const dir of [haSrcRoot, join(srcRoot, 'household-state')]) {
      for (const file of productionFiles(dir)) {
        const code = stripComments(readFileSync(file, 'utf8'))
        for (const forbidden of ['call_service', 'fire_event', 'execute_script']) {
          expect(
            code.includes(forbidden),
            `${relative(srcRoot, file)} must not reference actuation command "${forbidden}"`,
          ).toBe(false)
        }
      }
    }
  })

  it('prevents packages/ and apps/ from importing @secure-home/control-plane or its Home Assistant module (issue #29 AC #4)', () => {
    for (const group of ['packages', 'apps']) {
      const groupDir = join(repoRoot, group)
      for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const memberRoot = join(groupDir, entry.name)
        const manifestPath = join(memberRoot, 'package.json')
        let memberManifest: {
          dependencies?: Record<string, string>
          devDependencies?: Record<string, string>
        }
        try {
          memberManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
            dependencies?: Record<string, string>
            devDependencies?: Record<string, string>
          }
        } catch {
          continue
        }
        const deps = [
          ...Object.keys(memberManifest.dependencies ?? {}),
          ...Object.keys(memberManifest.devDependencies ?? {}),
        ]
        expect(
          deps.includes('@secure-home/control-plane'),
          `${group}/${entry.name} must never depend on @secure-home/control-plane`,
        ).toBe(false)
      }
    }
  })

  it('preserves offline unconfigured default bootstrap semantics with zero live Home Assistant wiring', async () => {
    const config = parseControlPlaneConfig({})
    expect(config.host).toBe('127.0.0.1')

    const boundary = new UnconfiguredHouseholdStateBoundary()
    expect(boundary.boundaryStatus()).toMatchObject({
      configured: false,
      mode: 'unconfigured_placeholder',
    })
    const outcome = await boundary.readEntityState({
      resourceType: 'device',
      resourceId: 'door:garage-main',
      correlationId: 'corr-arch-check',
    })
    expect(outcome.outcome).toBe('unavailable')

    const energyBoundary = new UnconfiguredEnergyTelemetryBoundary()
    expect(energyBoundary.boundaryStatus()).toMatchObject({
      configured: false,
      mode: 'unconfigured_placeholder',
    })
    const solarOutcome = await energyBoundary.readSolarGenerationState({
      kind: 'device',
      id: 'energy:solar-main',
      sensitivity: 'non-sensitive',
      home_id: 'home:primary',
      capability_class: 'capability:energy_telemetry',
    })
    expect(solarOutcome.outcome).toBe('unavailable')
  })

  it('isolates Gridwise read-only telemetry strictly inside src/gridwise/ with zero write/actuation verbs or paths', () => {
    const gridwiseFiles = productionFiles(gridwiseSrcRoot)
    expect(gridwiseFiles.length).toBeGreaterThanOrEqual(4)

    for (const file of gridwiseFiles) {
      const code = stripComments(readFileSync(file, 'utf8'))
      const rel = relative(srcRoot, file).replace(/\\/g, '/')
      for (const forbidden of [
        '/actions',
        '/preferences',
        "'POST'",
        '"POST"',
        "'PUT'",
        '"PUT"',
        "'DELETE'",
        '"DELETE"',
        "'PATCH'",
        '"PATCH"',
      ]) {
        expect(
          code.includes(forbidden),
          `${rel} must not contain write/actuation path or HTTP verb ${forbidden}`,
        ).toBe(false)
      }
      expect(/\bprocess\.env\b/.test(code), `${rel} must not read ambient process.env`).toBe(false)
    }

    // Outside src/gridwise/, no production file in control-plane imports internal gridwise client/credential modules directly.
    for (const file of productionFiles()) {
      const rel = relative(srcRoot, file).replace(/\\/g, '/')
      if (rel.startsWith('gridwise/')) {
        continue
      }
      const code = stripComments(readFileSync(file, 'utf8'))
      expect(
        /gridwise\/(?:client|credential|normalizer)/.test(code),
        `${rel} must import gridwise only through src/gridwise/index.js`,
      ).toBe(false)
      expect(
        code.includes('/status/current'),
        `${rel} must not hardcode Gridwise upstream endpoint /status/current outside src/gridwise/`,
      ).toBe(false)
    }

    // Ensure no production source file in packages/, apps/, or agents/ references gridwise.
    const collectSrcDirs = (dir: string, depth = 0): string[] => {
      if (depth > 4) return []
      let entries: Dirent[]
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return []
      }
      const found: string[] = []
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
          continue
        }
        const childPath = join(dir, entry.name)
        if (entry.name === 'src') {
          found.push(childPath)
        } else {
          found.push(...collectSrcDirs(childPath, depth + 1))
        }
      }
      return found
    }

    for (const group of ['packages', 'apps', 'agents']) {
      const srcDirs = collectSrcDirs(join(repoRoot, group))
      expect(srcDirs.length, `${group}/ should have at least one src/ directory`).toBeGreaterThan(0)
      for (const memberSrc of srcDirs) {
        let entries: Dirent[]
        try {
          entries = readdirSync(memberSrc, { recursive: true, withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
          if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.spec.ts')) continue
          const fullPath = join(entry.parentPath, entry.name)
          const code = stripComments(readFileSync(fullPath, 'utf8'))
          expect(
            /\bgridwise\b/i.test(code),
            `${relative(repoRoot, fullPath)} must not reference gridwise`,
          ).toBe(false)
        }
      }
    }
  })
})
