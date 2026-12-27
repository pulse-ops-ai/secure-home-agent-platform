import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(here, '..')
const srcRoot = join(packageRoot, 'src')

function productionFiles(): readonly string[] {
  const files: string[] = []
  for (const entry of readdirSync(srcRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.spec.ts')) continue
    files.push(join(entry.parentPath, entry.name))
  }
  return files
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}

describe('control-plane architectural boundaries (issue #26)', () => {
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

  it('declares no Home Assistant, OpenFGA, persistence ORM/driver, or runner-control dependencies', () => {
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
})
