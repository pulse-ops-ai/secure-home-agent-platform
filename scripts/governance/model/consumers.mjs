/** Closed genesis and current inventories. Discovery scans every tracked byte. */
import { canonicalSerialize, decodeUtf8, isObject, parseStrictJson } from './canonical.mjs'
import {
  BRIDGE_RECORDS,
  DECISION_INDEX,
  extractDecisionIndexAcceptanceRecords,
} from './decision-evidence.mjs'
import { CANDIDATE_PATHS } from './digests.mjs'
import { isCanonicalRepoPath } from './paths.mjs'

export const CONSUMER_DISPOSITIONS = Object.freeze([
  'generated-region',
  'stable-pointer',
  'historical-record',
  'retained-semantic-prose',
  'not-a-governance-consumer',
])

// D7.2c owns the path/explanation set, not knowledge-review metadata or byte
// pins. The frozen inventory selects these paths; its manifest's S witnesses
// the exact content adjudicated by the reviewed correction.
export const RETAINED_SEMANTIC_KNOWLEDGE = Object.freeze([
  Object.freeze({
    path: 'knowledge/platform/governance/decisions.md',
    explanation: 'Explains how decisions change and explicitly avoids individual decision state.',
  }),
  Object.freeze({
    path: 'knowledge/platform/governance/precedence.md',
    explanation:
      'Explains precedence and makes portable knowledge subordinate to governed contracts.',
  }),
  Object.freeze({
    path: 'knowledge/platform/worker-conventions/placement.md',
    explanation:
      'Explains durable placement conventions and carries no live worker or program state.',
  }),
])

function retainedModelKnowledgePaths() {
  const paths = RETAINED_SEMANTIC_KNOWLEDGE.map(({ path }) => path).sort()
  if (new Set(paths).size !== paths.length)
    throw new Error('D7.2c: frozen/model retained path-set mismatch: duplicate model path')
  return paths
}

/** The existing reason's contract-specific prefix selects from frozen data.
 * The model is a conformance assertion, never an intersection or discovery filter.
 */
export function retainedSemanticKnowledgePaths(inventory) {
  const frozenPaths = inventory.rows
    .filter(
      (row) =>
        row.disposition === 'retained-semantic-prose' &&
        typeof row.retainedReason === 'string' &&
        row.retainedReason.startsWith(
          'Exact-byte-reviewed portable-knowledge source, governed separately by ADR-0016.',
        ),
    )
    .map((row) => row.path)
    .sort()
  const modelPaths = retainedModelKnowledgePaths()
  if (
    new Set(frozenPaths).size !== frozenPaths.length ||
    canonicalSerialize(frozenPaths) !== canonicalSerialize(modelPaths)
  )
    throw new Error('D7.2c: frozen/model retained path-set mismatch')
  return frozenPaths
}

/** Before extraction may retain prose, compare inventory bytes with bound S. */
export function requireRetainedSemanticKnowledgeBytes(snapshot, sourceSnapshot) {
  // Once an inventory exists, re-extraction must conform to its frozen set too.
  // Initial extraction (before a candidate exists) uses the reviewed model set.
  const [consumerPath] = CANDIDATE_PATHS
  const frozen = snapshot.entries.get(consumerPath)
  const paths = frozen
    ? retainedSemanticKnowledgePaths(parseStrictJson(decodeUtf8(frozen.bytes)))
    : retainedModelKnowledgePaths()
  for (const path of paths) {
    const actual = snapshot.entries.get(path)
    const witness = sourceSnapshot.entries.get(path)
    if (
      actual?.mode !== '100644' ||
      witness?.mode !== '100644' ||
      !(actual.bytes instanceof Uint8Array) ||
      !(witness.bytes instanceof Uint8Array) ||
      !Buffer.from(actual.bytes).equals(Buffer.from(witness.bytes))
    )
      throw new Error('D7.2c: retained knowledge source changed; semantic review required: ' + path)
  }
}

const CLAIMS = [
  [
    'decision-lifecycle',
    /(?:ADR-\d{4}[\s\S]{0,160}\b(?:Accepted|Proposed|Superseded|Rejected)\b|(?:accepted|proposed) (?:ADR|set|decision))/iu,
  ],
  [
    'question-resolution',
    /(?:\bU(?:[1-9]|1[01])\b[\s\S]{0,120}\b(?:open|closed|resolved|unresolved)|(?:open|closed|resolved|unresolved)[\s\S]{0,80}\bU(?:[1-9]|1[01])\b)/iu,
  ],
  [
    'program-state',
    /(?:GATE-U[46]|\bL(?:[2-9]|10)\b[\s\S]{0,100}\b(?:Complete|Planned|InProgress|landed|blocked|next|waits|ready|prerequisite))/iu,
  ],
]

/** ADR-0021 §10 Tier 1 mechanical copied-field prohibitions. */
export const PROHIBITED_COPIED_FIELDS = Object.freeze([
  Object.freeze([
    'decision-range',
    /\bADR-\d{4}\s*(?:through|[–—-])\s*(?:ADR-)?\d{4}[^.\n]{0,120}\b(?:are|remain)\s+(?:all\s+)?(?:Accepted|Active)\b/iu,
  ]),
  Object.freeze([
    'resolved-count',
    /\b(?:of the (?:tracked set|eleven tracked questions)[^\n]{0,100}(?:two|\d+) (?:are|items have ever been) (?:closed|resolved)|resolved(?:Question)?Count\s*[:=]\s*\d+)/iu,
  ]),
  Object.freeze([
    'question-status-list',
    /^\s*\|\s*(?:Question|U-item|ID)\s*\|[^\n]*\b(?:Status|State)\b[^\n]*\n[^\n]*\n(?:[^\n]*\n)*?\s*\|\s*U(?:[1-9]|1[01])\s*\|[^\n]*\b(?:Open|Closed|Resolved|Unresolved)\b/imu,
  ]),
  Object.freeze([
    'adr-status-table',
    /^\s*\|\s*(?:ADR|ID)\s*\|[^\n]*\b(?:Status|State)\b[^\n]*\n[^\n]*\n(?:[^\n]*\n)*?\s*\|\s*ADR-\d{4}\s*\|[^\n]*\b(?:Proposed|Accepted|Active|Superseded|Rejected|Withdrawn|Deprecated)\b/imu,
  ]),
  Object.freeze([
    'program-blocker-summary',
    /^\s*(?:[-*>]\s*)?(?:blockedOn|blockers|unsatisfiedPrerequisites)\s*[:=]|^\s*\|\s*(?:runner\/)?(?:L\d+|GATE-U\d+)\s*\|[^\n]*\b(?:NotReady|Ready|Blocked)\b/imu,
  ]),
])

const DECLARATIVE_STATUS_ASSERTIONS = Object.freeze([
  Object.freeze([
    'decision-lifecycle-assertion',
    /\bADR-\d{4}\s+(?:is|was|has\s+been|remains?)\s+(?:now\s+)?(?:Accepted|Active|Superseded|Rejected|Withdrawn|Deprecated)\b/giu,
  ]),
  Object.freeze([
    'question-resolution-assertion',
    /\bU(?:[1-9]|1[01])\s+(?:is|was|has\s+been|remains?)\s+(?:now\s+)?(?:closed|resolved)\b/giu,
  ]),
  Object.freeze([
    'gate-satisfaction-assertion',
    /\bGATE-U[46]\s+(?:is|was|has\s+been|remains?)\s+(?:now\s+)?(?:satisfied|cleared|passed)\b/giu,
  ]),
  Object.freeze([
    'program-node-assertion',
    /\b(?:runner\/)?L(?:[2-9]|10)\s+(?:is|was|has\s+been|remains?)\s+(?:now\s+)?(?:ready|complete|completed)\b/giu,
  ]),
])

const CONDITIONAL_CLAUSE =
  /\b(?:until|after|once|when|before|unless|if|while|whether|assume|assuming|suppose|pending|waits?\s+(?:on|for))\b/iu

/** Closed set of registered generated-region markers (mirrors render-governance-state.mjs). */
export const REGISTERED_PROJECTION_MARKERS = Object.freeze([
  Object.freeze({ target: 'docs/decisions/INDEX.md', region: 'decision-lifecycle' }),
  Object.freeze({
    target: 'docs/architecture/unresolved-decisions.md',
    region: 'question-summary',
  }),
  Object.freeze({
    target: 'docs/architecture/unresolved-decisions.md',
    region: 'resolution-banners',
  }),
])

const TIER2_CODE_OR_TEST_PATTERNS = [
  // Product service, package, app, and household agent implementation source/test files
  /^(?:services|packages|apps|agents\/implementations)\/.+\.(?:ts|tsx|mts|cts|js|mjs|cjs|py)$/u,
  // Repository tests outside governance fixtures
  /^tests\/(?!fixtures\/governance\/).+\.(?:py|ts|tsx|js|mjs|cjs)$/u,
  // Framework conformance test suite documentation
  /^tests\/framework-conformance\/README\.md$/u,
  // Ledger-pinned generated contract JSON schemas
  /^schemas\/[^/]+\/\d+\.\d+\.\d+\.json$/u,
]

const TIER2_PRODUCT_DOC_PATTERNS = [
  // Nested workspace module/package READMEs (top-level domain/service READMEs remain Tier 1)
  /^(?:services\/[^/]+\/src\/|packages\/[^/]+\/|apps\/[^/]+\/|agents\/implementations\/|profiles\/household\/[^/]+\/).*README\.md$/u,
  /^schemas\/(?!automation\/)[^/]+\/README\.md$/u,
  // Canonical coding-agent role definitions & portable skills
  /^docs\/agents\/.+$/u,
  /^docs\/skills\/.+$/u,
  // Operational runbooks beyond frozen INDEX.md and pi-bootstrap.md
  /^docs\/operations\/(?!INDEX\.md$|pi-bootstrap\.md$).+\.md$/u,
  // Pi host infrastructure templates, manifests, and verification scripts
  /^deploy\/pi\/.+$/u,
]

const TIER2_ARCHIVED_PATTERNS = [
  // Archived OpenSpec changes (immutable historical-record under D7.2a)
  /^openspec\/changes\/archive\/.+$/u,
]

/** Closed ADR-0021 §10 Tier 2 routine product/engineering surface classifier.
 *
 * Returns 'code-or-test' | 'product-doc' | 'archived-openspec' | null.
 * Never exempts docs/decisions/**, docs/architecture/**, governance/**,
 * scripts/**, knowledge/**, active openspec/changes/<id>/**, or root files.
 */
export function classifyTier2Surface(path) {
  if (typeof path !== 'string' || !isCanonicalRepoPath(path)) return null
  if (TIER2_ARCHIVED_PATTERNS.some((pattern) => pattern.test(path))) return 'archived-openspec'
  if (TIER2_CODE_OR_TEST_PATTERNS.some((pattern) => pattern.test(path))) return 'code-or-test'
  if (TIER2_PRODUCT_DOC_PATTERNS.some((pattern) => pattern.test(path))) return 'product-doc'
  return null
}

export function isTier2RoutineSurface(path) {
  return classifyTier2Surface(path) !== null
}

function stripNonProse(text) {
  return text
    .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2\s*$/gmu, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/[*_`]/gu, '')
}

/** Mechanical ADR-0021 §10 copied-field detector. */
export function prohibitedCopiedFieldHits(text, { includeDeclarativeStatus = false } = {}) {
  const prose = stripNonProse(text)
  const hits = []
  for (const [field, pattern] of PROHIBITED_COPIED_FIELDS) {
    if (pattern.test(prose)) hits.push(field)
  }
  if (includeDeclarativeStatus) {
    for (const [field, pattern] of DECLARATIVE_STATUS_ASSERTIONS) {
      for (const match of prose.matchAll(pattern)) {
        const sentenceStart = Math.max(
          prose.lastIndexOf('\n', match.index),
          prose.lastIndexOf('.', match.index),
          prose.lastIndexOf(';', match.index),
          prose.lastIndexOf(',', match.index),
        )
        const clause = prose.slice(sentenceStart + 1, match.index)
        if (CONDITIONAL_CLAUSE.test(clause)) continue
        hits.push(field)
        break
      }
    }
  }
  return hits
}

/** Any governance projection marker (aligned with render-governance-state.mjs) not registered for `path`. */
export function unregisteredProjectionMarkers(path, text) {
  const found = []
  for (const match of text.matchAll(/<!--\s*governance:(?:begin|end)\s+([^\s>]+?)\s*-->/gu)) {
    const region = match[1]
    if (!REGISTERED_PROJECTION_MARKERS.some((p) => p.target === path && p.region === region)) {
      found.push(region)
    }
  }
  return found
}

function decodeEntryText(entry) {
  try {
    return decodeUtf8(entry.bytes)
  } catch {
    return Buffer.from(entry.bytes).toString('latin1')
  }
}

function isTestCodePath(path) {
  return (
    path.startsWith('tests/') ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) ||
    /_test\.py$/u.test(path)
  )
}

/** Check Tier 2 product/code surface for ADR-0021 §10 mechanical violations (ADV-G22 / ADV-G24). */
export function tier2SurfaceViolations(path, entry, tier2 = classifyTier2Surface(path)) {
  if (!tier2 || !(entry?.bytes instanceof Uint8Array)) return []
  const text = decodeEntryText(entry)
  const violations = []
  if (!path.startsWith('tests/')) {
    for (const region of unregisteredProjectionMarkers(path, text)) {
      violations.push({
        code: 'ADV-G22',
        path,
        message: 'unregistered projection marker: ' + region,
      })
    }
  }
  if (tier2 === 'product-doc' || (tier2 === 'code-or-test' && !isTestCodePath(path))) {
    for (const field of prohibitedCopiedFieldHits(text, { includeDeclarativeStatus: true })) {
      violations.push({
        code: 'ADV-G24',
        path,
        message: 'prohibited hand-maintained ' + field,
      })
    }
  }
  return violations
}

export function discoverConsumers(snapshot) {
  const result = []
  for (const [path, entry] of snapshot.entries) {
    if (!(entry.bytes instanceof Uint8Array))
      throw new Error('ADV-G46: unreadable tracked entry: ' + path)
    let text
    try {
      text = decodeUtf8(entry.bytes)
    } catch {
      // Still scan ASCII claims in arbitrary tracked bytes. Appending an
      // invalid UTF-8 byte must not hide an otherwise readable governance copy.
      text = Buffer.from(entry.bytes).toString('latin1')
    }
    const factClasses = CLAIMS.filter(([, pattern]) => pattern.test(text))
      .map(([name]) => name)
      .sort()
    if (factClasses.length) result.push({ path, factClasses })
  }
  return result.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export function consumerCounts(inventory) {
  return Object.fromEntries(
    CONSUMER_DISPOSITIONS.map((disposition) => [
      disposition,
      inventory.rows.filter((row) => row.disposition === disposition).length,
    ]),
  )
}

export function validateConsumerInventory(
  inventory,
  snapshot,
  problems = [],
  historicalSnapshot = snapshot,
) {
  const add = (code, path, message) => problems.push({ code, path, message })
  const start = problems.length
  if (
    !isObject(inventory) ||
    inventory.schemaVersion !== 1 ||
    !Array.isArray(inventory.rows) ||
    Object.keys(inventory).sort().join(',') !== 'rows,schemaVersion'
  ) {
    add('ADV-G46', '$.consumers', 'inventory is a closed version-one rows object')
    return false
  }
  const seen = new Set()
  const discovered = new Map(discoverConsumers(snapshot).map((row) => [row.path, row.factClasses]))
  for (const row of inventory.rows) {
    const path = '$.consumers.' + row?.path
    if (
      !isObject(row) ||
      Object.keys(row).sort().join(',') !==
        'disposition,factClasses,generatedRegions,historicalIdentity,migrationLanding,path,retainedReason'
    ) {
      add('ADV-G46', path, 'inventory row has unknown or missing fields')
      continue
    }
    if (seen.has(row.path) || !snapshot.entries.has(row.path))
      add('ADV-G46', path, 'duplicate or absent inventory path')
    seen.add(row.path)
    if (!CONSUMER_DISPOSITIONS.includes(row.disposition))
      add('ADV-G46', path, 'unknown disposition')
    if (canonicalSerialize(row.factClasses) !== canonicalSerialize(discovered.get(row.path) ?? []))
      add('ADV-G46', path, 'fact classes differ from complete tracked-file discovery')
    if (!discovered.has(row.path) && row.disposition !== 'not-a-governance-consumer')
      add('ADV-G46', path, 'only an exact classified exclusion may have no detected claim')
    if (row.migrationLanding !== 'PR-3')
      add('ADV-G46', path, 'the atomic migration belongs to PR-3')
    if (
      !Array.isArray(row.generatedRegions) ||
      (row.disposition === 'generated-region') !== row.generatedRegions.length > 0
    )
      add('ADV-G46', path, 'generated region identifiers belong only to generated-region rows')
    if (
      ['retained-semantic-prose', 'not-a-governance-consumer', 'historical-record'].includes(
        row.disposition,
      ) &&
      (typeof row.retainedReason !== 'string' || !row.retainedReason.trim())
    )
      add('ADV-G47', path, 'retained material needs a specific reason')
    if (row.disposition === 'historical-record') {
      const archived = row.path.startsWith('openspec/changes/archive/')
      const acceptedDecision =
        /^docs\/decisions\/ADR-\d{4}-.+\.md$/u.test(row.path) &&
        /^- \*\*Status:\*\* Accepted$/mu.test(
          decodeUtf8(snapshot.entries.get(row.path)?.bytes ?? new Uint8Array()),
        )
      const recordedEvidence =
        row.path.startsWith('docs/spikes/') ||
        row.path.startsWith('openspec/specs/') ||
        BRIDGE_RECORDS.includes(row.path)
      // No blanket active-change exemption. An extra identity string is not proof.
      if (!archived && !acceptedDecision && !recordedEvidence)
        add('ADV-G54', path, 'historical status needs an archive or verified immutable record')
      if (
        row.historicalIdentity?.class !== 'local-git-commit' ||
        row.historicalIdentity.value !== historicalSnapshot.commit ||
        !historicalSnapshot.entries.has(row.path) ||
        Object.keys(row.historicalIdentity).sort().join(',') !== 'class,value'
      )
        add('ADV-G54', path, 'historical row must bind its exact observed source path')
    } else if (row.historicalIdentity !== null)
      add('ADV-G54', path, 'live rows carry no historical exemption')
  }
  for (const path of discovered.keys()) {
    if (seen.has(path)) continue
    const tier2 = classifyTier2Surface(path)
    if (!tier2 || tier2 === 'archived-openspec') {
      add('ADV-G46', '$.consumers.' + path, 'detected governance surface has no inventory row')
    }
  }
  // Scan ALL tracked entries (including CLAIMS-less Tier 2 files, retained-semantic-prose,
  // and archived OpenSpec) for mechanical ADV-G22 / ADV-G24 violations pre-activation.
  for (const [path, entry] of snapshot.entries) {
    if (!(entry?.bytes instanceof Uint8Array) || CANONICAL_ARTIFACTS.has(path)) continue
    const tier2 = classifyTier2Surface(path)
    if (!seen.has(path) && tier2) {
      for (const violation of tier2SurfaceViolations(path, entry, tier2)) {
        add(violation.code, violation.path, violation.message)
      }
      continue
    }
    if (!path.startsWith('scripts/') && !path.startsWith('tests/')) {
      for (const region of unregisteredProjectionMarkers(path, decodeEntryText(entry))) {
        add('ADV-G22', path, 'unregistered projection marker: ' + region)
      }
    }
  }
  return problems.length === start
}

const ROW_FIELDS =
  'disposition,factClasses,generatedRegions,historicalIdentity,migrationLanding,path,retainedReason'
const FACT_CLASSES = new Set(CLAIMS.map(([name]) => name))

// These exact artifacts are owned by the registry, genesis proof and renderer.
// This is not a directory exemption, and does not include governance/README.md.
const CANONICAL_ARTIFACTS = new Set([
  'governance/state.json',
  'governance/consumers.json',
  'governance/genesis-source-manifest.json',
  'governance/STATE.md',
])

function decisionConsumerRow(path, factClasses) {
  return {
    path,
    factClasses,
    disposition: 'retained-semantic-prose',
    generatedRegions: [],
    historicalIdentity: null,
    migrationLanding: null,
    retainedReason:
      'Decision text and its checked lifecycle header remain authored; ' +
      'the registry owns current lifecycle and terminal bytes remain digest-bound.',
  }
}

/** Preserve every predecessor row exactly. No disappearance or reclassification
 * is implicit in a weaker scan result, a file move, or a lifecycle transition.
 */
export function preserveConsumerRows(before, after, problems) {
  const target = new Map((after?.rows ?? []).map((row) => [row?.path, row]))
  for (const row of before?.rows ?? [])
    if (
      isObject(row) &&
      canonicalSerialize(row) !== canonicalSerialize(target.get(row.path) ?? null)
    )
      problems.push({
        code: 'ADV-G46',
        path: '$.consumers.' + row.path,
        message: 'existing consumer rows cannot be removed or reclassified',
      })
}

/** Current coverage is separate from the immutable pre-migration observation.
 * The only v1 extension is an explicit row for a registered decision. History
 * proves that row and decision first arrived together in the initial lifecycle.
 */
export function validateCurrentConsumerInventory(
  bytes,
  frozen,
  state,
  snapshot,
  problems,
  { enforceMechanicalSurfaceChecks = false, sourceSnapshot } = {},
) {
  const add = (path, message) => problems.push({ code: 'ADV-G46', path, message })
  const addCode = (code, path, message) => problems.push({ code, path, message })
  let inventory
  try {
    const text = decodeUtf8(bytes)
    inventory = parseStrictJson(text)
    if (canonicalSerialize(inventory) !== text) throw new Error('noncanonical consumer inventory')
    if (
      !isObject(inventory) ||
      inventory.schemaVersion !== 1 ||
      !Array.isArray(inventory.rows) ||
      Object.keys(inventory).sort().join(',') !== 'rows,schemaVersion'
    )
      throw new Error('inventory is a closed version-one rows object')
  } catch (error) {
    add('governance/consumers.json', error.message)
    return {}
  }
  const rows = new Map()
  const frozenPaths = new Set(frozen.rows.map((row) => row.path))
  const adrs = new Map((state.adrs ?? []).map((adr) => [adr.path, adr]))
  const discovered = discoverConsumers(snapshot)
  for (const row of inventory.rows) {
    const path = '$.consumers.' + row?.path
    if (
      !isObject(row) ||
      Object.keys(row).sort().join(',') !== ROW_FIELDS ||
      !isCanonicalRepoPath(row.path) ||
      !Array.isArray(row.factClasses) ||
      row.factClasses.some((name) => !FACT_CLASSES.has(name)) ||
      new Set(row.factClasses).size !== row.factClasses.length ||
      row.factClasses.join(',') !== [...row.factClasses].sort().join(',')
    ) {
      add(path, 'invalid closed consumer row')
      continue
    }
    if (rows.has(row.path)) add(path, 'duplicate consumer path')
    rows.set(row.path, row)
    if (!CANDIDATE_PATHS.includes(row.path) && !snapshot.entries.has(row.path))
      add(path, 'registered consumer path is absent')
    if (!frozenPaths.has(row.path)) {
      const adr = adrs.get(row.path)
      if (
        !adr ||
        !row.path.startsWith('docs/decisions/' + adr.id + '-') ||
        !row.path.endsWith('.md') ||
        !row.factClasses.includes('decision-lifecycle') ||
        canonicalSerialize(row) !==
          canonicalSerialize(decisionConsumerRow(row.path, row.factClasses))
      )
        add(path, 'new consumer rows are limited to explicitly registered decision mirrors')
    }
  }
  preserveConsumerRows(frozen, inventory, problems)
  for (const { path, factClasses } of discovered) {
    if (CANONICAL_ARTIFACTS.has(path)) continue
    const row = rows.get(path)
    if (!row) {
      const tier2 = classifyTier2Surface(path)
      if (!tier2) add('$.consumers.' + path, 'detected governance surface has no inventory row')
      continue
    }
    if (
      factClasses.some((name) => !row.factClasses.includes(name)) &&
      !['stable-pointer', 'not-a-governance-consumer'].includes(row.disposition)
    ) {
      add('$.consumers.' + path, 'detected fact class is not covered by the registered row')
    }
  }
  // Mechanical ADR-0021 §10 Tier 1 & Tier 2 enforcement:
  // - Tier 2 routine product docs cannot copy governed lifecycle assertions (ADV-G24)
  //   or introduce unregistered projection markers (ADV-G22).
  // - Registered stable-pointer and generated-region surfaces cannot reintroduce
  //   prohibited copied fields (ADV-G24) or corrupt projection markers (ADV-G22).
  // - Historical acceptance records in docs/decisions/INDEX.md remain witness-bound (ADV-G54).
  if (enforceMechanicalSurfaceChecks) {
    for (const [path, entry] of snapshot.entries) {
      if (CANONICAL_ARTIFACTS.has(path)) continue
      const row = rows.get(path)
      if (!row) {
        const tier2 = classifyTier2Surface(path)
        if (tier2) {
          for (const violation of tier2SurfaceViolations(path, entry, tier2)) {
            addCode(violation.code, violation.path, violation.message)
          }
        } else if (!path.startsWith('scripts/') && !path.startsWith('tests/')) {
          const text = decodeEntryText(entry)
          for (const region of unregisteredProjectionMarkers(path, text)) {
            addCode('ADV-G22', path, 'unregistered projection marker: ' + region)
          }
        }
        continue
      }
      if (CANDIDATE_PATHS.includes(path)) continue
      if (!path.startsWith('scripts/') && !path.startsWith('tests/')) {
        for (const region of unregisteredProjectionMarkers(path, decodeEntryText(entry))) {
          addCode('ADV-G22', path, 'unregistered projection marker: ' + region)
        }
      }
      if (!['stable-pointer', 'generated-region'].includes(row.disposition)) continue
      let authored = decodeEntryText(entry)
      const regions = REGISTERED_PROJECTION_MARKERS.filter((p) => p.target === path)
      for (const { region } of regions) {
        const begin = `<!-- governance:begin ${region} -->`
        const end = `<!-- governance:end ${region} -->`
        const start = authored.indexOf(begin)
        const stop = authored.indexOf(end)
        if (
          start < 0 ||
          stop < start ||
          authored.indexOf(begin, start + 1) >= 0 ||
          authored.indexOf(end, stop + 1) >= 0
        ) {
          addCode('ADV-G22', path, 'registered markers are missing, duplicated or inverted')
          continue
        }
        authored = authored.slice(0, start) + authored.slice(stop + end.length)
      }
      if (path === DECISION_INDEX && sourceSnapshot) {
        const records = extractDecisionIndexAcceptanceRecords(authored)
        const sourceEntry = sourceSnapshot.entries.get(DECISION_INDEX)
        if (sourceEntry?.bytes instanceof Uint8Array) {
          const witnessed = new Set(extractDecisionIndexAcceptanceRecords(sourceEntry.bytes))
          if (witnessed.size > 0) {
            const seenRecords = new Set()
            for (const record of records) {
              if (!witnessed.has(record)) {
                addCode(
                  'ADV-G54',
                  path,
                  'historical acceptance section differs from immutable source witness',
                )
              } else if (seenRecords.has(record)) {
                addCode(
                  'ADV-G54',
                  path,
                  'historical acceptance section is duplicated in decision index',
                )
              } else {
                seenRecords.add(record)
                authored = authored.replace(record, '')
              }
            }
            for (const required of witnessed) {
              if (!seenRecords.has(required)) {
                addCode(
                  'ADV-G54',
                  path,
                  'historical acceptance section was removed from decision index',
                )
                break
              }
            }
          }
        }
      }
      const includeDeclarativeStatus =
        row.disposition === 'stable-pointer' && !path.startsWith('openspec/changes/')
      for (const field of prohibitedCopiedFieldHits(authored, { includeDeclarativeStatus })) {
        addCode('ADV-G24', path, 'prohibited hand-maintained ' + field)
      }
    }
  }
  // Enumerate files as well as claims: malformed or absent lifecycle prose must
  // not hide an ADR from the registry/header checks.
  for (const path of snapshot.entries.keys())
    if (/^docs\/decisions\/ADR-\d{4}-.+\.md$/u.test(path) && !adrs.has(path))
      add('$.consumers.' + path, 'decision file has no registry record')
  for (const path of adrs.keys())
    if (!rows.has(path)) add('$.consumers.' + path, 'registered decision has no consumer row')
  return { inventory, discovered }
}
