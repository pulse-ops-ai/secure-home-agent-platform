/**
 * REPOSITORY OBSERVATIONS, CARRYING NO RULES.
 *
 * This adapter answers questions about what the repository contains. It decides
 * nothing: not which identity class an evidence record is required to use, not
 * whether an unreachable object is fatal, not whether a stage rule applies to a
 * given form. Those are governance semantics and live in the model, so that a
 * reader looking for "why was this refused" has exactly one place to look.
 *
 * ABSENCE AND FAILURE ARE DIFFERENT ANSWERS. An earlier version mapped every
 * nonzero Git exit to `undefined`, which meant a corrupt object store, a broken
 * Git, or any unexpected failure was reported as "this path is absent" — and
 * absence is exactly what several stage rules REQUIRE. A checker that satisfies
 * a required absence by failing to look is worse than one that crashes. Every
 * observation therefore returns PRESENT, ABSENT, or ERROR, and only an expected
 * miss may be ABSENT.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

/** The three answers an observation can give. */
export const PRESENT = 'PRESENT'
export const ABSENT = 'ABSENT'
export const OBSERVATION_ERROR = 'OBSERVATION_ERROR'

/**
 * Git's own vocabulary for "that name does not resolve".
 *
 * Enumerated rather than inferred from the exit code, because Git uses 128 for
 * both "this path is not in that tree" and "this repository is broken".
 */
const EXPECTED_MISS =
  /(?:does not exist in|not a valid object name|Not a valid object name|exists on disk, but not in|unknown revision or path not in the working tree|no such path)/i

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function run(repoRoot, args, { buffer = false, input } = {}) {
  try {
    const stdout = execFileSync('git', args, {
      cwd: repoRoot,
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
      encoding: buffer ? undefined : 'utf8',
      input,
      maxBuffer: 128 * 1024 * 1024,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
    return { status: PRESENT, stdout }
  } catch (error) {
    const stderr = String(error?.stderr ?? '')
    // A spawn failure has no stderr from Git at all: Git never ran, so nothing
    // was observed and nothing may be concluded.
    if (error?.code === 'ENOENT' || stderr === '') {
      return { status: OBSERVATION_ERROR, reason: error?.message ?? 'git could not be executed' }
    }
    if (EXPECTED_MISS.test(stderr)) return { status: ABSENT, reason: stderr.trim() }
    return { status: OBSERVATION_ERROR, reason: stderr.trim() }
  }
}

/** Shared immutable object/tree cache for one repository evaluation. */
export function createGitTreeCache() {
  return {
    resolved: new Map(),
    commitExists: new Map(),
    blobShas: new Map(),
    trees: new Map(),
    fullTrees: new Map(),
    pathExists: new Map(),
    reachableByHead: new Map(),
  }
}

function loadFullTree(repoRoot, oid, fullTrees) {
  if (fullTrees.has(oid)) return fullTrees.get(oid)
  const listed = run(repoRoot, ['ls-tree', '-r', '-z', '--full-tree', oid])
  if (listed.status !== PRESENT) {
    const answer = { status: listed.status }
    fullTrees.set(oid, answer)
    return answer
  }
  const files = new Map()
  const dirs = new Set()
  for (const record of listed.stdout.split('\0')) {
    if (record === '') continue
    const tab = record.indexOf('\t')
    const [mode, type, objectId] = record.slice(0, tab).split(' ')
    const path = record.slice(tab + 1)
    files.set(path, { mode, type, objectId })
    let slash = path.indexOf('/')
    while (slash !== -1) {
      dirs.add(path.slice(0, slash))
      slash = path.indexOf('/', slash + 1)
    }
  }
  const answer = { status: PRESENT, files, dirs }
  fullTrees.set(oid, answer)
  return answer
}

function loadReachableSet(repoRoot, head, reachableByHead) {
  if (reachableByHead.has(head)) return reachableByHead.get(head)
  const listed = run(repoRoot, [
    '-c',
    'core.commitGraph=false',
    'rev-list',
    '--end-of-options',
    head,
  ])
  if (listed.status !== PRESENT) {
    reachableByHead.set(head, null)
    return null
  }
  const set = new Set()
  for (const line of listed.stdout.split('\n')) {
    if (line.length === 40) set.add(line)
  }
  reachableByHead.set(head, set)
  return set
}

function isSimpleRepoPath(repoPath) {
  if (
    typeof repoPath !== 'string' ||
    repoPath === '' ||
    repoPath.startsWith('/') ||
    repoPath.endsWith('/')
  )
    return false
  for (const segment of repoPath.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return false
  }
  return true
}

function hashBlobsBatch(repoRoot, oids, blobShas) {
  const missing = [...new Set(oids)].filter((oid) => !blobShas.has(oid))
  if (missing.length === 0) return true
  const batch = run(repoRoot, ['cat-file', '--batch'], {
    buffer: true,
    input: missing.join('\n') + '\n',
  })
  if (batch.status !== PRESENT) return false
  const buf = batch.stdout
  let offset = 0
  for (const oid of missing) {
    const end = buf.indexOf(10, offset)
    if (end < 0) return false
    const [actual, type, sizeText] = buf.subarray(offset, end).toString('utf8').split(' ')
    const size = Number(sizeText)
    if (
      actual !== oid ||
      type !== 'blob' ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      end + size + 1 >= buf.length ||
      buf[end + size + 1] !== 10
    ) {
      return false
    }
    blobShas.set(oid, sha256(buf.subarray(end + 1, end + size + 1)))
    offset = end + size + 2
  }
  return offset === buf.length
}

/**
 * Observations over one repository.
 *
 * `head` is the revision reachability is measured from. It is a parameter
 * rather than a literal so a caller can observe a specific revision, but it is
 * never a branch NAME the model reasons about — the model asks "is this
 * reachable", and the adapter answers.
 */
export function createGitTreeObserver(repoRoot, { head = 'HEAD', sharedCache } = {}) {
  const cache = sharedCache ?? createGitTreeCache()

  /** Does this revision resolve at all? Asked before concluding any absence. */
  const revisionResolves = (oid) => {
    if (cache.resolved.has(oid)) return cache.resolved.get(oid)
    if (typeof oid === 'string' && /^[0-9a-f]{40}$/.test(oid)) {
      const reachable = loadReachableSet(repoRoot, head, cache.reachableByHead)
      if (reachable?.has(oid)) {
        const answer = { status: PRESENT, stdout: oid + '\n' }
        cache.resolved.set(oid, answer)
        return answer
      }
    }
    const answer = run(repoRoot, ['rev-parse', '--verify', `${oid}^{commit}`])
    cache.resolved.set(oid, answer)
    return answer
  }

  const observer = {
    /** Does this object exist in the local object store at all? */
    commitExists(oid) {
      if (typeof oid !== 'string' || !/^[0-9a-f]{40}$/.test(oid)) return ABSENT
      if (cache.commitExists.has(oid)) return cache.commitExists.get(oid)
      const reachable = loadReachableSet(repoRoot, head, cache.reachableByHead)
      if (reachable?.has(oid)) {
        cache.commitExists.set(oid, PRESENT)
        return PRESENT
      }
      const status = run(repoRoot, ['cat-file', '-e', `${oid}^{commit}`]).status
      cache.commitExists.set(oid, status)
      return status
    },

    /**
     * Is it in the CURRENT history?
     *
     * Presence and reachability are different facts, and only the second is
     * durable. `git fetch origin refs/pull/<n>/head` puts a commit in the store
     * that no ref keeps alive; it can be pruned, and nothing in the repository's
     * own history depends on it. Reachability is a property of the graph, so no
     * branch name takes part in the answer.
     */
    isReachable(oid) {
      const exists = observer.commitExists(oid)
      if (exists !== PRESENT) return exists
      const reachable = loadReachableSet(repoRoot, head, cache.reachableByHead)
      if (reachable?.has(oid)) return PRESENT
      const result = run(repoRoot, ['merge-base', '--is-ancestor', oid, head])
      // `--is-ancestor` reports "no" with exit 1 and no stderr, which is an
      // ANSWER; only a real failure carries Git's own error text.
      if (result.status === OBSERVATION_ERROR && /^$/.test(String(result.reason ?? ''))) {
        return ABSENT
      }
      return result.status === PRESENT ? PRESENT : ABSENT
    },

    /** Does a path exist at a revision, as a directory or a file? */
    pathExistsAt(oid, repoPath) {
      const key = `${oid}\0${repoPath}`
      if (cache.pathExists.has(key)) return cache.pathExists.get(key)
      const resolves = revisionResolves(oid)
      // Absence of a PATH may only be concluded from a revision that resolves.
      if (resolves.status !== PRESENT) {
        const answer = resolves.status === ABSENT ? OBSERVATION_ERROR : resolves.status
        cache.pathExists.set(key, answer)
        return answer
      }
      if (isSimpleRepoPath(repoPath)) {
        const full = loadFullTree(repoRoot, resolves.stdout.trim(), cache.fullTrees)
        if (full.status === PRESENT) {
          const answer = full.files.has(repoPath) || full.dirs.has(repoPath) ? PRESENT : ABSENT
          cache.pathExists.set(key, answer)
          return answer
        }
      }
      const typed = run(repoRoot, ['cat-file', '-t', `${oid}:${repoPath}`])
      let answer
      if (typed.status === PRESENT) answer = PRESENT
      else if (typed.status === ABSENT) answer = ABSENT
      else answer = OBSERVATION_ERROR
      cache.pathExists.set(key, answer)
      return answer
    },

    /**
     * Every file under a root at a revision: relative path -> mode and
     * exact-byte digest.
     *
     * Returns `{ status, entries }`. ABSENT means the root genuinely is not
     * there; ERROR means the question could not be answered and the caller must
     * refuse rather than treat it as an empty tree.
     */
    treeAt(oid, rootPath) {
      const key = `${oid}\0${rootPath}`
      if (cache.trees.has(key)) return cache.trees.get(key)
      const resolves = revisionResolves(oid)
      if (resolves.status !== PRESENT) {
        const answer = { status: resolves.status === ABSENT ? OBSERVATION_ERROR : resolves.status }
        cache.trees.set(key, answer)
        return answer
      }

      const records = []
      const blobOids = []
      let usedFullTree = false
      if (isSimpleRepoPath(rootPath)) {
        const full = loadFullTree(repoRoot, resolves.stdout.trim(), cache.fullTrees)
        if (full.status === PRESENT && !full.files.has(rootPath)) {
          usedFullTree = true
          if (!full.dirs.has(rootPath)) {
            const answer = { status: ABSENT }
            cache.trees.set(key, answer)
            return answer
          }
          const prefix = rootPath + '/'
          for (const [path, meta] of full.files) {
            if (!path.startsWith(prefix)) continue
            const relative = path.slice(prefix.length)
            records.push({ relative, mode: meta.mode, type: meta.type, objectId: meta.objectId })
            if (meta.type === 'blob') blobOids.push(meta.objectId)
          }
        }
      }
      if (!usedFullTree) {
        const listed = run(repoRoot, ['ls-tree', '-r', '-z', '--full-tree', `${oid}:${rootPath}`])
        if (listed.status !== PRESENT) {
          const answer = { status: listed.status }
          cache.trees.set(key, answer)
          return answer
        }
        for (const record of listed.stdout.split('\0')) {
          if (record === '') continue
          const [meta, relative] = record.split('\t')
          const [mode, type, objectId] = meta.split(/\s+/)
          records.push({ relative, mode, type, objectId })
          if (type === 'blob') blobOids.push(objectId)
        }
      }

      if (!hashBlobsBatch(repoRoot, blobOids, cache.blobShas)) {
        const answer = { status: OBSERVATION_ERROR }
        cache.trees.set(key, answer)
        return answer
      }

      const entries = new Map()
      for (const { relative, mode, type, objectId } of records) {
        if (type !== 'blob') {
          // A gitlink or anything else is reported WITH its real mode so the
          // model can refuse it; it is never silently dropped.
          entries.set(relative, { mode, sha256: undefined })
          continue
        }
        entries.set(relative, { mode, sha256: cache.blobShas.get(objectId) })
      }
      const answer = { status: PRESENT, entries }
      cache.trees.set(key, answer)
      return answer
    },

    /** The same observations against the working revision. */
    currentTree(rootPath) {
      return observer.treeAt(head, rootPath)
    },

    currentPathExists(repoPath) {
      return observer.pathExistsAt(head, repoPath)
    },
  }

  return observer
}
