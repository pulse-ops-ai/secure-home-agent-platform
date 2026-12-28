#!/usr/bin/env node
/**
 * resolve-ci-refs.mjs — resolve event-specific base/head commits for CI gates.
 *
 * Single source of truth for `.github/workflows/checks.yml` across:
 *   - pull_request       (pull_request.base.sha .. pull_request.head.sha)
 *   - merge_group        (merge_group.base_sha  .. merge_group.head_sha)
 *   - push               (event.before          .. github.sha)
 *   - workflow_dispatch  (no explicit base; full target fan-out / inferred history)
 *
 * FAIL-CLOSED CONTRACT FOR `merge_group`:
 *   A merge queue entry builds a synthetic merge commit whose parent
 *   `merge_group.base_sha` may be either the target branch tip (entry #1) or
 *   the preceding merge-group commit (entry #2+). A missing, empty, all-zeros,
 *   malformed, equal (`base === head`), or unreachable `merge_group.base_sha`
 *   or `merge_group.head_sha` ALWAYS exits non-zero. It NEVER silently falls
 *   back to `HEAD~1`, `origin/main`, or `git ls-files`.
 *
 * Node standard library only — no dependencies, so CI can invoke it before
 * workspace installation.
 */

import { execFileSync } from 'node:child_process'
import { appendFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i
const ALL_ZEROS_RE = /^0+$/

export function normalizeSha(value) {
  if (typeof value !== 'string') return ''
  return value.trim()
}

export function isAllZerosSha(value) {
  const normalized = normalizeSha(value)
  return normalized.length > 0 && ALL_ZEROS_RE.test(normalized)
}

export function isValidSha(value) {
  const normalized = normalizeSha(value)
  return SHA_RE.test(normalized) && !ALL_ZEROS_RE.test(normalized)
}

function hasCommit(root, sha) {
  if (!isValidSha(sha)) return false
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    return true
  } catch {
    return false
  }
}

function tryFetchCommit(root, remote, sha) {
  if (!isValidSha(sha)) return false
  try {
    execFileSync('git', ['fetch', '--no-tags', '--quiet', remote, sha], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
  } catch {
    return false
  }
  return hasCommit(root, sha)
}

function ensureCommit(root, remote, sha, allowFetch) {
  if (hasCommit(root, sha)) return true
  if (allowFetch) return tryFetchCommit(root, remote, sha)
  return false
}

function assertSingleLine(name, value) {
  if (/[\r\n]/.test(value)) {
    throw new Error(`${name} contains a newline character and cannot be written to GITHUB_OUTPUT`)
  }
}

/**
 * Resolve event-specific base/head commit SHAs.
 *
 * @param {object} options
 * @param {'history'|'select'} options.mode
 * @param {string} options.eventName
 * @param {string} [options.root]
 * @param {string} [options.remote]
 * @param {boolean} [options.fetch]
 * @param {string} [options.prBase]
 * @param {string} [options.prHead]
 * @param {string} [options.mergeGroupBase]
 * @param {string} [options.mergeGroupHead]
 * @param {string} [options.before]
 * @param {string} [options.sha]
 */
export function resolveCiRefs(options) {
  const mode = options?.mode
  if (mode !== 'history' && mode !== 'select') {
    throw new Error(`--mode must be "history" or "select", got ${JSON.stringify(mode)}`)
  }

  const eventName = normalizeSha(options.eventName)
  if (eventName === '') {
    throw new Error('event name is required (--event-name or EVENT_NAME / GITHUB_EVENT_NAME)')
  }

  const root = resolve(options.root ?? DEFAULT_ROOT)
  const remote = normalizeSha(options.remote) || 'origin'
  const allowFetch = Boolean(options.fetch)

  const prBase = normalizeSha(options.prBase)
  const prHead = normalizeSha(options.prHead)
  const mergeGroupBase = normalizeSha(options.mergeGroupBase)
  const mergeGroupHead = normalizeSha(options.mergeGroupHead)
  const before = normalizeSha(options.before)
  const commitSha = normalizeSha(options.sha)

  if (eventName === 'merge_group') {
    if (!isValidSha(mergeGroupBase)) {
      throw new Error(
        `merge_group requires a valid non-zero merge_group.base_sha (got ${JSON.stringify(mergeGroupBase)}); failing closed without fallback`,
      )
    }

    const head = mergeGroupHead || commitSha
    if (!isValidSha(head)) {
      throw new Error(
        `merge_group requires a valid non-zero merge_group.head_sha / github.sha (got ${JSON.stringify(head)}); failing closed`,
      )
    }

    if (
      mergeGroupHead !== '' &&
      commitSha !== '' &&
      mergeGroupHead.toLowerCase() !== commitSha.toLowerCase()
    ) {
      throw new Error(
        `merge_group.head_sha (${mergeGroupHead}) disagrees with github.sha (${commitSha}); failing closed`,
      )
    }

    if (mergeGroupBase.toLowerCase() === head.toLowerCase()) {
      throw new Error(
        `merge_group.base_sha and head_sha are identical (${head}); refusing vacuous comparison window`,
      )
    }

    if (!ensureCommit(root, remote, head, allowFetch)) {
      throw new Error(
        `merge_group head commit "${head}" is not reachable in this repository; failing closed`,
      )
    }

    if (!ensureCommit(root, remote, mergeGroupBase, allowFetch)) {
      throw new Error(
        `merge_group baseline commit "${mergeGroupBase}" is not reachable in this repository` +
          (allowFetch ? ` (after attempting git fetch from ${remote})` : '') +
          '; failing closed without fallback',
      )
    }

    return {
      eventName,
      base: mergeGroupBase,
      head,
      fallbackAll: false,
    }
  }

  if (eventName === 'pull_request') {
    const head = prHead || commitSha
    if (prBase === '' || isAllZerosSha(prBase)) {
      return {
        eventName,
        base: '',
        head,
        fallbackAll: mode === 'select',
      }
    }

    const basePresent = ensureCommit(root, remote, prBase, allowFetch)
    const headPresent = head !== '' && ensureCommit(root, remote, head, allowFetch)
    if (mode === 'select') {
      if (!basePresent || !headPresent) {
        return {
          eventName,
          base: '',
          head,
          fallbackAll: true,
        }
      }
      return {
        eventName,
        base: prBase,
        head,
        fallbackAll: false,
      }
    }

    return {
      eventName,
      base: prBase,
      head,
      fallbackAll: false,
    }
  }

  if (eventName === 'push') {
    const head = commitSha
    if (before === '' || isAllZerosSha(before)) {
      return {
        eventName,
        base: '',
        head,
        fallbackAll: mode === 'select',
      }
    }

    const basePresent = ensureCommit(root, remote, before, allowFetch)
    const headPresent = head !== '' && ensureCommit(root, remote, head, allowFetch)
    if (mode === 'select') {
      if (!basePresent || !headPresent) {
        return {
          eventName,
          base: '',
          head,
          fallbackAll: true,
        }
      }
      return {
        eventName,
        base: before,
        head,
        fallbackAll: false,
      }
    }

    return {
      eventName,
      base: before,
      head,
      fallbackAll: false,
    }
  }

  // workflow_dispatch or any non-diff event: no explicit baseline; select mode
  // fails safe by running every target and history gates infer a baseline.
  return {
    eventName,
    base: '',
    head: commitSha,
    fallbackAll: mode === 'select',
  }
}

function parseCliArgs(argv) {
  const valueFlags = new Set([
    '--mode',
    '--event-name',
    '--pr-base',
    '--pr-head',
    '--merge-group-base',
    '--merge-group-head',
    '--before',
    '--sha',
    '--root',
    '--remote',
    '--github-output',
  ])
  const boolFlags = new Set(['--fetch', '--json'])
  const parsed = {}

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (boolFlags.has(flag)) {
      parsed[flag] = true
      continue
    }
    if (!valueFlags.has(flag)) {
      throw new Error(`unknown option "${flag}"`)
    }
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${flag} requires a value`)
    }
    if (flag in parsed) {
      throw new Error(`${flag} was supplied twice`)
    }
    parsed[flag] = value
    index += 1
  }

  return parsed
}

function main() {
  let cli
  try {
    cli = parseCliArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`✗ resolve-ci-refs — ${error.message}`)
    console.error(
      '    usage: resolve-ci-refs.mjs --mode <history|select> [--event-name <name>] [--fetch] [--github-output <path>] [--json]',
    )
    process.exit(1)
  }

  const env = process.env
  let resolved
  try {
    resolved = resolveCiRefs({
      mode: cli['--mode'],
      eventName: cli['--event-name'] ?? env.EVENT_NAME ?? env.GITHUB_EVENT_NAME ?? '',
      root: cli['--root'] ?? DEFAULT_ROOT,
      remote: cli['--remote'] ?? 'origin',
      fetch: Boolean(cli['--fetch']),
      prBase: cli['--pr-base'] ?? env.PR_BASE_SHA ?? '',
      prHead: cli['--pr-head'] ?? env.PR_HEAD_SHA ?? '',
      mergeGroupBase: cli['--merge-group-base'] ?? env.MERGE_GROUP_BASE_SHA ?? '',
      mergeGroupHead: cli['--merge-group-head'] ?? env.MERGE_GROUP_HEAD_SHA ?? '',
      before: cli['--before'] ?? env.PUSH_BEFORE ?? '',
      sha: cli['--sha'] ?? env.COMMIT_SHA ?? env.GITHUB_SHA ?? '',
    })
  } catch (error) {
    console.error(`✗ resolve-ci-refs — ${error.message}`)
    process.exit(1)
  }

  const githubOutput = cli['--github-output']
  if (githubOutput !== undefined) {
    assertSingleLine('base', resolved.base)
    assertSingleLine('head', resolved.head)
    appendFileSync(
      githubOutput,
      `base=${resolved.base}\nhead=${resolved.head}\nfallback_all=${String(resolved.fallbackAll)}\n`,
      'utf8',
    )
  }

  if (cli['--json']) {
    process.stdout.write(`${JSON.stringify(resolved, null, 2)}\n`)
  } else {
    const label = resolved.fallbackAll
      ? 'fallback=all-targets'
      : `base=${resolved.base || '(inferred)'} head=${resolved.head || '(none)'}`
    console.log(`✓ resolve-ci-refs (${resolved.eventName}/${cli['--mode']}) — ${label}`)
  }
}

const invokedDirectly = (() => {
  if (process.argv[1] === undefined) return false
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (invokedDirectly) main()
