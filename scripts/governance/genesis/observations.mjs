/** Rules-free, exact-revision observations for genesis and freshness. */
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { createHistoryReader, PRESENT } from '../history/index.mjs'
import { containedPath, createContainmentCache } from '../git-tree/contained-read.mjs'

// Exact-object evidence must not silently observe a local replacement graph.
const exactObjects = () => ({ ...process.env, GIT_NO_REPLACE_OBJECTS: '1' })

export function sourceManifestPath(statePath) {
  if (statePath === 'governance/state.json') return 'governance/genesis-source-manifest.json'
  const slash = statePath.lastIndexOf('/')
  return statePath.slice(0, slash + 1) + 'source-manifest.json'
}

/** Immutable commit/path observations can be shared within one evaluation. */
export function cacheTreeObservations(observer) {
  const wrapped = { ...observer }
  for (const method of ['treeAt', 'pathExistsAt', 'commitExists', 'isReachable']) {
    const cache = new Map()
    wrapped[method] = (...args) => {
      const key = JSON.stringify(args)
      if (!cache.has(key)) cache.set(key, observer[method](...args))
      return cache.get(key)
    }
  }
  return wrapped
}

/** Preparation-only view, including not-yet-added candidate files. It carries
 * NO commit identity and is never an activation-base/freshness observation.
 */
export function readCheckoutSnapshot(root) {
  const listing = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  const containment = createContainmentCache(root)
  const entries = new Map()
  for (const path of [...new Set(listing.split('\0').filter(Boolean))].sort()) {
    const { absolute, missing } = containedPath(root, path, containment)
    if (missing) continue // A tracked deletion is absent from the preparation view.
    const stats = lstatSync(absolute)
    if (!stats.isFile()) continue
    const bytes = new Uint8Array(readFileSync(absolute))
    entries.set(path, { path, mode: (stats.mode & 0o111) === 0 ? '100644' : '100755', bytes })
  }
  return { entries }
}

/** Preparation/application observation, separate from ordinary source discovery.
 * Bind every Git-visible authored path (including untracked files), full POSIX
 * modes and ancestor layout. Recursively observe the model-selected evidence /
 * promotion roots even when Git ignores a new member there. Never follow links.
 * Only the writer's exact, privately allocated staging directories are omitted
 * by the final fence; no CLI input can supply an exclusion.
 */
export function readProjectionPreparationSnapshot(root, includeRoots, stagingDirectories = []) {
  const listing = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  const containment = createContainmentCache(root)
  const entries = new Map()
  const layout = new Map()
  const recursed = new Set()
  const omitted = (path) =>
    stagingDirectories.some((directory) => path === directory || path.startsWith(directory + '/'))
  const observe = (path, recursive = false) => {
    if (omitted(path)) return
    if (!recursive && layout.has(path)) return
    if (recursive && recursed.has(path)) return
    if (path !== '.' && !layout.has(dirname(path))) observe(dirname(path))
    const { absolute, missing } = containedPath(root, path, containment)
    if (missing) {
      layout.set(path, { path, kind: 'absent', mode: null })
      return
    }
    const stats = lstatSync(absolute)
    if (!stats.isFile() && !stats.isDirectory())
      throw new Error('unsupported preparation layout member: ' + path)
    const mode = stats.mode & 0o7777
    layout.set(path, { path, kind: stats.isDirectory() ? 'directory' : 'file', mode })
    if (stats.isDirectory()) {
      if (recursive) {
        recursed.add(path)
        for (const name of readdirSync(absolute).sort())
          observe(path === '.' ? name : path + '/' + name, true)
      }
    } else if (!entries.has(path)) {
      let bytes
      try {
        bytes = new Uint8Array(readFileSync(absolute))
      } catch {
        bytes = undefined
      }
      if (!bytes) throw new Error('preparation member disappeared during observation: ' + path)
      entries.set(path, {
        path,
        mode: mode & 0o111 ? '100755' : '100644',
        permissions: mode,
        bytes,
      })
    }
  }
  for (const path of [...new Set(listing.split('\0').filter(Boolean))].sort()) observe(path)
  for (const path of includeRoots) observe(path, true)
  return {
    entries,
    layout: [...layout.values()].sort((a, b) => (a.path === b.path ? 0 : a.path < b.path ? -1 : 1)),
  }
}

class LazySnapshotMap extends Map {
  constructor(rows, loadBlobsBatch, blobCache) {
    super()
    this._blobOids = []
    this._byDir = new Map()
    this._allLoaded = false
    this._materialized = new Set()
    this._loadBlobsBatch = loadBlobsBatch
    this._blobCache = blobCache
    for (const row of rows) {
      if (row.type === 'blob') {
        this._blobOids.push(row.oid)
        const dir = dirname(row.path)
        let siblings = this._byDir.get(dir)
        if (!siblings) {
          siblings = []
          this._byDir.set(dir, siblings)
        }
        siblings.push(row.oid)
        super.set(row.path, { path: row.path, mode: row.mode, type: row.type, oid: row.oid })
      } else {
        super.set(row.path, { ...row, bytes: undefined })
      }
    }
  }

  _bindEntry(path, entry) {
    if (entry.type !== 'blob' || this._materialized.has(path)) return entry
    this._materialized.add(path)
    const blobCache = this._blobCache
    const loadBlobsBatch = this._loadBlobsBatch
    const byDir = this._byDir
    const oid = entry.oid
    if (blobCache.has(oid)) {
      entry.bytes = blobCache.get(oid)
      return entry
    }
    Object.defineProperty(entry, 'bytes', {
      enumerable: true,
      configurable: true,
      get() {
        if (!blobCache.has(oid)) {
          const siblings = byDir.get(dirname(path))
          loadBlobsBatch(siblings && siblings.length <= 64 ? siblings : [oid])
        }
        const value = blobCache.get(oid)
        Object.defineProperty(entry, 'bytes', {
          enumerable: true,
          configurable: true,
          writable: true,
          value,
        })
        return value
      },
    })
    return entry
  }

  get(path) {
    const entry = super.get(path)
    if (!entry) return undefined
    return this._bindEntry(path, entry)
  }

  _hydrateAll() {
    if (this._allLoaded) return
    this._loadBlobsBatch(this._blobOids)
    for (const [path, entry] of super.entries()) {
      if (entry.type === 'blob') {
        this._materialized.add(path)
        Object.defineProperty(entry, 'bytes', {
          enumerable: true,
          configurable: true,
          writable: true,
          value: this._blobCache.get(entry.oid),
        })
      }
    }
    this._allLoaded = true
  }

  [Symbol.iterator]() {
    this._hydrateAll()
    return super[Symbol.iterator]()
  }

  entries() {
    this._hydrateAll()
    return super.entries()
  }

  values() {
    this._hydrateAll()
    return super.values()
  }

  forEach(callbackFn, thisArg) {
    this._hydrateAll()
    return super.forEach(callbackFn, thisArg)
  }
}

export function createGenesisReader(root, sharedCache) {
  const history = createHistoryReader(root)
  const cache = new Map()
  const blobCache = new Map()
  const fullTrees = sharedCache?.fullTrees

  function loadBlobsBatch(oids) {
    const missing = []
    const seen = new Set()
    for (const oid of oids) {
      if (!blobCache.has(oid) && !seen.has(oid)) {
        seen.add(oid)
        missing.push(oid)
      }
    }
    if (missing.length === 0) return
    const batch = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root,
      env: exactObjects(),
      input: missing.join('\n') + '\n',
      maxBuffer: 128 * 1024 * 1024,
    })
    let offset = 0
    for (const oid of missing) {
      const end = batch.indexOf(10, offset)
      if (end < 0) throw new Error('truncated source observation')
      const [actual, type, sizeText] = batch.subarray(offset, end).toString('utf8').split(' ')
      const size = Number(sizeText)
      if (
        actual !== oid ||
        type !== 'blob' ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        end + size + 1 >= batch.length ||
        batch[end + size + 1] !== 10
      )
        throw new Error('invalid source observation')
      blobCache.set(oid, new Uint8Array(batch.subarray(end + 1, end + size + 1)))
      offset = end + size + 2
    }
    if (offset !== batch.length) throw new Error('extra source observation bytes')
  }

  function readSnapshot(revision) {
    if (typeof revision === 'string' && cache.has(revision)) return cache.get(revision)
    const resolved = history.resolveCommit(revision)
    if (resolved.status !== PRESENT)
      throw new Error('source revision is not observable: ' + revision)
    if (cache.has(resolved.oid)) {
      if (typeof revision === 'string') cache.set(revision, cache.get(resolved.oid))
      return cache.get(resolved.oid)
    }
    let rows
    const cachedTree = fullTrees?.get(resolved.oid)
    if (cachedTree?.status === PRESENT) {
      rows = []
      for (const [path, meta] of cachedTree.files) {
        rows.push({ path, mode: meta.mode, type: meta.type, oid: meta.objectId })
      }
    } else {
      const listing = execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', resolved.oid], {
        cwd: root,
        env: exactObjects(),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
      rows = listing
        .split('\0')
        .filter(Boolean)
        .map((line) => {
          const tab = line.indexOf('\t')
          const [mode, type, oid] = line.slice(0, tab).split(' ')
          return { path: line.slice(tab + 1), mode, type, oid }
        })
      if (fullTrees) {
        const files = new Map()
        const dirs = new Set()
        for (const row of rows) {
          files.set(row.path, { mode: row.mode, type: row.type, objectId: row.oid })
          let slash = row.path.indexOf('/')
          while (slash !== -1) {
            dirs.add(row.path.slice(0, slash))
            slash = row.path.indexOf('/', slash + 1)
          }
        }
        fullTrees.set(resolved.oid, { status: PRESENT, files, dirs })
      }
    }
    const snapshot = {
      commit: resolved.oid,
      entries: new LazySnapshotMap(rows, loadBlobsBatch, blobCache),
    }
    cache.set(resolved.oid, snapshot)
    if (typeof revision === 'string') cache.set(revision, snapshot)
    return snapshot
  }

  readSnapshot.prefetchOids = loadBlobsBatch
  return readSnapshot
}

function parseCommitObject(revision, bytes) {
  const separator = bytes.indexOf('\n\n')
  if (separator < 0) throw new Error('unreadable commit object: ' + revision)
  const header = bytes.subarray(0, separator).toString('utf8')
  const timestamp = (role) => {
    const match = new RegExp('^' + role + ' .+ <[^>]*> (-?\\d+) [+-]\\d{4}$', 'mu').exec(header)
    if (!match) throw new Error('unreadable encoded ' + role + ' timestamp')
    return new Date(Number(match[1]) * 1000).toISOString().replace('.000Z', 'Z')
  }
  return {
    identity: revision,
    parents: [...header.matchAll(/^parent ([0-9a-f]{40})$/gmu)].map((m) => m[1]),
    message: new Uint8Array(bytes.subarray(separator + 2)),
    gitAuthorAt: timestamp('author'),
    gitCommitterAt: timestamp('committer'),
  }
}

/** Raw commit-object observations. Encoded dates are not wall-clock evidence. */
export function createCommitReader(root) {
  const cache = new Map()
  const pathHistoryCache = new Map()

  const prefetchCommits = (revisions) => {
    const missing = []
    const seen = new Set()
    for (const rev of revisions) {
      if (
        typeof rev === 'string' &&
        /^[0-9a-f]{40}$/u.test(rev) &&
        !cache.has(rev) &&
        !seen.has(rev)
      ) {
        seen.add(rev)
        missing.push(rev)
      }
    }
    if (missing.length === 0) return
    const batch = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root,
      env: exactObjects(),
      input: missing.join('\n') + '\n',
      maxBuffer: 16 * 1024 * 1024,
    })
    const staged = []
    let offset = 0
    for (const oid of missing) {
      const end = batch.indexOf(10, offset)
      if (end < 0) return
      const [actual, type, sizeText] = batch.subarray(offset, end).toString('utf8').split(' ')
      const size = Number(sizeText)
      if (
        actual !== oid ||
        type !== 'commit' ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        end + size + 1 >= batch.length ||
        batch[end + size + 1] !== 10
      )
        return
      const bytes = batch.subarray(end + 1, end + size + 1)
      staged.push([oid, parseCommitObject(oid, bytes)])
      offset = end + size + 2
    }
    if (offset !== batch.length) return
    for (const [oid, parsed] of staged) cache.set(oid, parsed)
  }

  const readCommit = (revision) => {
    if (cache.has(revision)) return cache.get(revision)
    const bytes = execFileSync('git', ['cat-file', 'commit', revision], {
      cwd: root,
      env: exactObjects(),
    })
    const result = parseCommitObject(revision, bytes)
    cache.set(revision, result)
    return result
  }
  const commitsChangingPath = (revision, path) => {
    const key = `${revision}\0${path}`
    if (pathHistoryCache.has(key)) return pathHistoryCache.get(key)
    const commits = execFileSync(
      'git',
      ['log', '--full-history', '--format=%H', revision, '--', path],
      {
        cwd: root,
        env: exactObjects(),
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      },
    )
      .trim()
      .split('\n')
      .filter(Boolean)
    pathHistoryCache.set(key, commits)
    return commits
  }
  return { readCommit, commitsChangingPath, prefetchCommits }
}

/** Metadata is supporting provenance, never proof that a named human acted. */
export function readPathHistory(root, revision, path) {
  const output = execFileSync(
    'git',
    ['log', '--reverse', '--format=%H%x09%cI%x09%s', revision, '--', path],
    { cwd: root, env: exactObjects(), encoding: 'utf8' },
  )
  return output
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [commit, gitCommitterAt, subject] = line.split('\t')
      return {
        commit,
        gitCommitterAt: new Date(gitCommitterAt).toISOString().replace('.000Z', 'Z'),
        subject,
      }
    })
}
