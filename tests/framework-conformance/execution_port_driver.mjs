#!/usr/bin/env node
/**
 * L8 execution-port driver (tests/framework-conformance/).
 *
 * Carries an already-produced `AdapterReport` through the REAL
 * `AdapterInvocationPort` consumer path of `@secure-home/runner-control`
 * (`Runner` -> `running` -> `classifyTerminalObservations` + `recordCalls`
 * -> `RecordingEventSink` + `RecordingEvidenceSink`) using the T0.2 curated
 * `createInMemoryPorts` composition factory.
 *
 * Launches nothing: `DeterministicAdapterInvocation` is a value-returning
 * port double; the L7 adapter process already ran to completion before this
 * subprocess started.
 *
 * Python <-> Node handoff contract (openspec/changes/runner-adapter-conformance-seed/design.md):
 *  - stdin:  one JSON document `{ profile_bytes, path_policy_bytes,
 *            gate_registry_bytes, request, report, pinned_base, cancel? }`
 *  - stdout: exactly one JSON document `{ events, evidence, conclusion }`,
 *            and nothing else on stdout
 *  - stderr: diagnostics only
 *  - exit 0: a result document was produced (including failure-class conclusions)
 *  - exit != 0: operational fault before producing a result document
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const RUNNER_CONTROL_DIST = new URL('../../services/runner-control/dist/index.js', import.meta.url)

const readStdin = async () => {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const distPath = fileURLToPath(RUNNER_CONTROL_DIST)
  if (!existsSync(distPath)) {
    process.stderr.write(
      `@secure-home/runner-control is not built (${distPath} missing). ` +
        'Run: corepack pnpm --filter @secure-home/runner-control run build\n',
    )
    process.exitCode = 2
    return
  }

  const raw = await readStdin()
  let handoff
  try {
    handoff = JSON.parse(raw)
  } catch (error) {
    process.stderr.write(
      `invalid handoff JSON: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    process.exitCode = 2
    return
  }

  if (handoff === null || typeof handoff !== 'object' || Array.isArray(handoff)) {
    process.stderr.write('handoff document must be a JSON object\n')
    process.exitCode = 2
    return
  }

  const { createInMemoryPorts, DeterministicAdapterInvocation, Runner } =
    await import('../../services/runner-control/dist/index.js')

  const documents = new Map([
    ['profile', handoff.profile_bytes],
    ['path_policy', handoff.path_policy_bytes],
    ['gate_registry', handoff.gate_registry_bytes],
  ])

  const authority = {
    read(request) {
      const bytes = documents.get(request.source)
      if (typeof bytes !== 'string') {
        return Promise.resolve({
          ok: false,
          source: { source: request.source },
          failure: `no handoff document for authority source "${request.source}"`,
        })
      }
      return Promise.resolve({
        ok: true,
        source: { source: request.source },
        bytes,
      })
    },
  }

  const observer = {
    observeBase() {
      return Promise.resolve({ ok: true, digest: handoff.pinned_base })
    },
    observe() {
      return Promise.resolve({ ok: true, changes: [] })
    },
  }

  const artifacts = {
    observe() {
      return Promise.resolve({ ok: true, artifacts: [] })
    },
  }

  const adapter = new DeterministicAdapterInvocation(handoff.report)
  const ports = createInMemoryPorts({ authority, adapter, observer, artifacts })
  const runner = new Runner(ports)
  const runId = handoff.request.run_id
  const signals =
    handoff.cancel === 'early' || handoff.cancel === true
      ? { interrupt: () => 'cancel' }
      : handoff.cancel === 'during_run'
        ? {
            interrupt: () =>
              ports.events.eventsOf(runId).some((event) => event.event_type === 'adapter.completed')
                ? 'cancel'
                : undefined,
          }
        : {}
  const conclusion = await runner.run(handoff.request, signals)

  const output = {
    events: ports.events.eventsOf(runId),
    evidence: ports.evidence.writesOf(runId),
    conclusion,
  }
  process.stdout.write(`${JSON.stringify(output)}\n`)
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  )
  process.exitCode = 1
})
