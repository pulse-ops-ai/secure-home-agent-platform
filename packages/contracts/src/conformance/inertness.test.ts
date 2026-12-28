/**
 * C-EX-004: the L2 contracts are inert — no production consumer outside
 * the contract layer (`packages/contracts`, `packages/events`) declares a
 * runtime dependency on them. Consumption begins at L3+, each landing
 * under its own authorization.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './helpers.js'

describe('inertness (C-EX-004)', () => {
  it('no production consumer outside the contract layer or its authorized consumers imports the contracts', () => {
    // Authorized consumers, each admitted narrowly by an explicit task
    // contract: the Layer 1–3 contract packages (`packages/contracts`,
    // `packages/events`, plus `packages/errors`, `packages/query-model`, and
    // `packages/api-contracts` admitted under Issue #28 / household-domain-contracts),
    // the runner consumers `packages/runner-core` (L3/#52) and
    // `services/runner-control` (L4/#27), and `services/control-plane` admitted
    // under Issue #29 (offline read-only Home Assistant state normalization into
    // canonical household contracts), Issue #30 (household topology consuming
    // canonical household resource and sensitivity contracts), Issue #34
    // (typed household audit events consuming `@secure-home/events`), and
    // `packages/agent-sdk` admitted under Issue #36 (governed read-only agent
    // SDK consuming canonical household state, resource, correlation, and
    // RFC 9457 ProblemDetails contracts), and
    // `agents/implementations/typescript/home-status` admitted under Issue #37
    // (offline deterministic read-only home-status agent consuming
    // `ExecutionProfile`, `Digest`, `PlatformResourceId`, `CorrelationId`, and
    // canonical household state/warning contracts). Any OTHER importer
    // (including `apps/web` or any unadmitted agent implementation) still fails.
    const layer = new Set([
      'packages/contracts',
      'packages/events',
      'packages/errors',
      'packages/query-model',
      'packages/api-contracts',
      'packages/agent-sdk',
      'packages/runner-core',
      'services/runner-control',
      'services/control-plane',
      'agents/implementations/typescript/home-status',
    ])
    const offenders: string[] = []
    for (const group of [
      'packages',
      'services',
      'apps',
      'agents/adapters/coding',
      'agents/implementations/typescript',
    ]) {
      const groupDir = join(repoRoot, group)
      for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const memberDir = `${group}/${entry.name}`
        let manifest: Record<string, unknown>
        try {
          manifest = JSON.parse(
            readFileSync(join(groupDir, entry.name, 'package.json'), 'utf8'),
          ) as Record<string, unknown>
        } catch {
          continue
        }
        const runtimeDeps = Object.keys(
          (manifest['dependencies'] as Record<string, string> | undefined) ?? {},
        )
        const touches = runtimeDeps.some(
          (dep) => dep === '@secure-home/contracts' || dep === '@secure-home/events',
        )
        if (touches && !layer.has(memberDir)) offenders.push(memberDir)
      }
    }
    expect(offenders).toEqual([])
  })
})
