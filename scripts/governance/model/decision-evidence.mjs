/** D12 temporal semantics, shared by extraction and current/history validation.
 * Observers supply immutable bytes; this module owns selection and agreement.
 * Local proof does not authenticate the human whose declaration is retained.
 */
import { canonicalSerialize, decodeUtf8 } from './canonical.mjs'
import { contentDigest, digestPreimage } from './digests.mjs'

export const DECISION_INDEX = 'docs/decisions/INDEX.md'
export const DECISION_INDEX_WITNESS_CONTRACT = 'decision-index-immutable-acceptance-witness-v1'
export const DECISION_PLAN = 'openspec/changes/governance-state-substrate/'
export const DECISION_RULE = 'governed-decision-date-transition-v1'
export const ARCHIVE_STAGE = '83e6cd8fa7d2d05ab246a39de039129b4056966d'
export const TEMPORAL_SOURCE = 'c82fda72927464d813ec769aee53f4079ebe3b20'
export const PREPARED_ARCHIVES = new Map([
  ['runner/L4', 'openspec/changes/archive/2026-09-13-runner-control-orchestration'],
  ['runner/L5', 'openspec/changes/archive/2026-09-13-runner-image-lineage'],
  ['runner/L7', 'openspec/changes/archive/2026-09-13-runner-platform-adapters'],
])
export const BRIDGE_PATH = DECISION_PLAN + 'bridge-evidence.json'
export const BRIDGE_RECORDS = [BRIDGE_PATH, DECISION_PLAN + 'bridge-verification.md']
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const textOf = (bytes) => decodeUtf8(bytes)
const headerOf = (text) => text.split(/^\s*---\s*$/mu)[0]
export function decisionStatus(bytes) {
  const matches = [...headerOf(textOf(bytes)).matchAll(/^- \*\*Status:\*\* (\w+)$/gmu)]
  if (matches.length !== 1) throw new Error('missing or duplicate lifecycle header')
  return matches[0][1]
}
const local = (value) => ({ class: 'local-git-commit', value })
const same = (a, b) => canonicalSerialize(a) === canonicalSerialize(b)

const REVIEW_STATUS = 'pro' + 'posed'
const NON_REVIEW_STATES = [
  'acc' + 'epted',
  'active',
  'super' + 'seded',
  'rej' + 'ected',
  'withdrawn',
  'deprecated',
].join('|')
const CLOSED_QUESTION_STATES = ['cl' + 'osed', 'res' + 'olved', 'dec' + 'ided'].join('|')
const UNDER_REVIEW_NON_REVIEW_CLAIM = new RegExp(
  '\\bADR-\\d{4}\\s+(?:is|was|has\\s+been|remains?)\\s+(?:now\\s+)?(?:' +
    NON_REVIEW_STATES +
    ')\\b',
  'iu',
)
const UNDER_REVIEW_QUESTION_CLAIM = new RegExp(
  '\\bU(?:[1-9]|1[01])\\b[^\\n.;:!?]{0,40}\\b(?:is|was|has\\s+been|are|were|remains?)\\b[^\\n.;:!?]{0,30}\\b(?:' +
    CLOSED_QUESTION_STATES +
    ')\\b',
  'iu',
)
const WHICH_TERMINAL_CLAIM = new RegExp('\\b(?:' + NON_REVIEW_STATES + ')\\b', 'iu')
const ACCEPTANCE_RECORD_HEADING = /^### ADR-\d{4} (?:acceptance|rejection) record$/u
const ALLOWED_INDEX_H2 = Object.freeze([
  'Conventions',
  'Acceptance record',
  'What acceptance does and does not unblock',
  'The foundational set',
  'Implementation decisions',
  'Under review',
  'Which ADRs apply to what I am changing?',
  'Deliberately not decided',
])
const ALLOWED_INDEX_H2_SET = new Set(ALLOWED_INDEX_H2)
const ACCEPTANCE_RECORD_SECTION =
  /^(#{2,3}) (?:ADR-\d{4} (?:acceptance|rejection) record|Acceptance record)\s*\n[\s\S]*?(?=^#{1,3} |$(?![\s\S]))/gmu

function splitIndexH2Sections(text) {
  const lines = text.split('\n')
  const preambleLines = []
  const sections = new Map()
  let currentHeading = null
  let currentLines = []
  const flush = () => {
    if (currentHeading === null) return
    sections.set(currentHeading, currentLines.join('\n').trimEnd())
  }
  for (const line of lines) {
    const match = /^## (.+)$/u.exec(line)
    if (match) {
      flush()
      const heading = match[1].trim()
      if (!ALLOWED_INDEX_H2_SET.has(heading)) {
        throw new Error('ADV-G73: unrecognized section in decision index: ' + heading)
      }
      if (sections.has(heading)) {
        throw new Error('ADV-G73: duplicate section in decision index: ' + heading)
      }
      currentHeading = heading
      currentLines = [line]
      continue
    }
    if (currentHeading === null) preambleLines.push(line)
    else currentLines.push(line)
  }
  flush()
  for (const heading of ALLOWED_INDEX_H2) {
    if (!sections.has(heading)) {
      throw new Error('ADV-G73: missing required section in decision index: ' + heading)
    }
  }
  return { preamble: preambleLines.join('\n').trimEnd(), sections }
}

function splitUnescapedPipes(text) {
  const cells = []
  let current = ''
  let backslashes = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\') {
      backslashes += 1
      current += ch
      continue
    }
    if (ch === '|' && backslashes % 2 === 0) {
      cells.push(current.trim())
      current = ''
      backslashes = 0
      continue
    }
    backslashes = 0
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function endsWithUnescapedPipe(text) {
  if (!text.endsWith('|')) return false
  let backslashes = 0
  for (let i = text.length - 2; i >= 0 && text[i] === '\\'; i -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 0
}

function parseTableCells(line, { allowPipeless = false } = {}) {
  const trimmed = line.trim()
  if (trimmed.startsWith('|')) {
    const inner = endsWithUnescapedPipe(trimmed)
      ? trimmed.slice(1, trimmed.length - 1)
      : trimmed.slice(1)
    return splitUnescapedPipes(inner)
  }
  if (allowPipeless) {
    const candidate = endsWithUnescapedPipe(trimmed)
      ? trimmed.slice(0, trimmed.length - 1)
      : trimmed
    const cells = splitUnescapedPipes(candidate)
    if (cells.length >= 2) return cells
  }
  return null
}

function isMarkdownDividerRow(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/u.test(cell))
}

function validateUnderReviewSection(sectionText) {
  const lines = sectionText.split('\n')
  const firstH3 = lines.findIndex((line) => /^### /u.test(line))
  const headLines = firstH3 === -1 ? lines.slice(1) : lines.slice(1, firstH3)
  const tailLines = firstH3 === -1 ? [] : lines.slice(firstH3)

  for (const line of headLines) {
    if (/^#{1,3} /u.test(line)) {
      throw new Error('ADV-G73: unexpected heading in Under review section: ' + line.trim())
    }
  }
  for (const line of tailLines) {
    if (/^#{1,3} /u.test(line) && !ACCEPTANCE_RECORD_HEADING.test(line)) {
      throw new Error('ADV-G73: unrecognized heading in Under review tail: ' + line.trim())
    }
  }

  const seenAdrs = new Set()
  for (const line of headLines) {
    const cells = parseTableCells(line, { allowPipeless: true })
    if (cells !== null) {
      if (isMarkdownDividerRow(cells)) continue
      if (cells[0].replace(/[*`_]/gu, '').trim().toLowerCase() === 'adr') continue
      if (cells.length < 3) {
        throw new Error('ADV-G73: malformed table row in Under review section')
      }
      const idMatch = /\b(ADR-\d{4})\b/u.exec(cells[0])
      if (!idMatch) {
        throw new Error('ADV-G73: missing ADR identifier in Under review row: ' + cells[0])
      }
      if (seenAdrs.has(idMatch[1])) {
        throw new Error('ADV-G73: duplicate ADR identifier in Under review section: ' + idMatch[1])
      }
      seenAdrs.add(idMatch[1])
      const normalizedStatus = cells[2].replace(/[*`_]/gu, '').trim().toLowerCase()
      if (normalizedStatus !== REVIEW_STATUS) {
        throw new Error(
          'ADV-G73: non-review decision status smuggled into Under review section: ' + cells[2],
        )
      }
      continue
    }
    const normalizedProse = line.replace(/[*`_]/gu, '').replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    if (
      UNDER_REVIEW_NON_REVIEW_CLAIM.test(normalizedProse) ||
      UNDER_REVIEW_QUESTION_CLAIM.test(normalizedProse)
    ) {
      throw new Error('ADV-G73: non-review lifecycle claim in Under review prose: ' + line.trim())
    }
  }
}

function immutableWhichAdrsLines(sectionText) {
  const kept = []
  for (const line of sectionText.split('\n')) {
    const cells = parseTableCells(line)
    if (cells !== null && cells.length >= 2 && !isMarkdownDividerRow(cells)) {
      const targetCol = cells[1]
      const normalized = targetCol.replace(/[*`_]/gu, '').replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
      const hasPostBaselineAdr = /\bADR-(?:002[5-9]|00[3-9]\d|0[1-9]\d{2}|[1-9]\d{3})\b/u.test(
        normalized,
      )
      const explicitlyDraft = new RegExp(
        '\\(' + REVIEW_STATUS + '\\s*[—–-]\\s*decides nothing yet',
        'iu',
      ).test(normalized)
      if (hasPostBaselineAdr && explicitlyDraft) {
        if (WHICH_TERMINAL_CLAIM.test(normalized) || UNDER_REVIEW_QUESTION_CLAIM.test(normalized)) {
          throw new Error(
            'ADV-G73: non-review lifecycle claim smuggled into draft guidance row: ' + line.trim(),
          )
        }
        continue
      }
    }
    kept.push(line)
  }
  return kept.join('\n').trimEnd()
}

/** Extract all verbatim structured acceptance/rejection record sections from INDEX.md. */
export function extractDecisionIndexAcceptanceRecords(bytes) {
  const text = typeof bytes === 'string' ? bytes : textOf(bytes)
  return [...text.matchAll(ACCEPTANCE_RECORD_SECTION)].map((match) => match[0].trimEnd())
}

/** Scoped immutable witness for docs/decisions/INDEX.md.
 *
 * Binds the top preamble, every immutable section (`Conventions`,
 * `Acceptance record`, `What acceptance does and does not unblock`,
 * `The foundational set`, `Implementation decisions`, baseline rows of
 * `Which ADRs apply to what I am changing?`, and `Deliberately not decided`),
 * plus every structured acceptance/rejection record verbatim. Rejects
 * unrecognized/duplicate sections, duplicate IDs, and any non-review status
 * smuggled into `## Under review` (before the first `###`) or guidance rows.
 */
export function immutableDecisionIndexWitness(bytes) {
  const text = typeof bytes === 'string' ? bytes : textOf(bytes)
  const { preamble, sections } = splitIndexH2Sections(text)
  validateUnderReviewSection(sections.get('Under review'))
  const acceptanceRecords = extractDecisionIndexAcceptanceRecords(text)
  if (acceptanceRecords.length === 0) {
    throw new Error('ADV-G73: decision index lacks immutable acceptance records')
  }
  if (new Set(acceptanceRecords).size !== acceptanceRecords.length) {
    throw new Error('ADV-G73: duplicate acceptance record in decision index')
  }
  return digestPreimage({
    contract: DECISION_INDEX_WITNESS_CONTRACT,
    preamble,
    conventions: sections.get('Conventions'),
    acceptanceRecord: sections.get('Acceptance record'),
    unblockScope: sections.get('What acceptance does and does not unblock'),
    foundationalSet: sections.get('The foundational set'),
    implementationDecisions: sections.get('Implementation decisions'),
    acceptanceRecords,
    whichAdrsImmutableLines: immutableWhichAdrsLines(
      sections.get('Which ADRs apply to what I am changing?'),
    ),
    deliberatelyNotDecided: sections.get('Deliberately not decided'),
  })
}

export function isDecisionDate(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function one(values, description) {
  const distinct = [...new Set(values)]
  if (distinct.length !== 1) throw new Error('missing or conflicting ' + description)
  return distinct[0]
}

/** Human declarations only: never author/committer names or metadata dates. */
export function decisionDeclaration(path, bytes, indexBytes) {
  const header = headerOf(textOf(bytes))
  const id = /^# (ADR-\d{4}): /mu.exec(header)?.[1]
  const lifecycle = decisionStatus(bytes)
  if (!id || !['Accepted', 'Rejected'].includes(lifecycle))
    throw new Error('not an Accepted/Rejected ADR: ' + path)
  const dates = []
  const actors = []
  const readDate = (value) => {
    if (!isDecisionDate(value)) throw new Error('invalid governed decision date: ' + id)
    dates.push(value)
  }
  const readActor = (value) => {
    const found = [...value.matchAll(/@[A-Za-z0-9][A-Za-z0-9-]*/gu)].map((m) => m[0])
    if (!found.length) throw new Error('unparseable declared actor: ' + id)
    actors.push(...found)
  }
  let headerDate = false
  for (const line of header.split('\n')) {
    if (new RegExp('^\\s*[-*]?\\s*\\**' + lifecycle + '\\**\\s*:', 'iu').test(line)) {
      const match = new RegExp('^- \\*\\*' + lifecycle + ':\\*\\* (.+)$', 'u').exec(line)
      if (!match) throw new Error('unparseable decision-date header: ' + id)
      if (headerDate) throw new Error('duplicate decision-date header: ' + id)
      readDate(match[1])
      headerDate = true
    }
    const actor = /^- \*\*(?:Deciders?|Accepted by|Rejected by):\*\* (.+)$/u.exec(line)
    if (/^\s*[-*]?\s*\**(?:Deciders?|Accepted by|Rejected by)\**\s*:/iu.test(line) && !actor)
      throw new Error('unparseable actor declaration: ' + id)
    if (actor) readActor(actor[1])
  }
  const index = indexBytes === undefined ? '' : textOf(indexBytes)
  const headings = [...index.matchAll(/^#{2,3} (.+)$/gmu)]
  const indexRecords = []
  for (let i = 0; i < headings.length; i += 1) {
    const title = headings[i][1]
    const section = index.slice(headings[i].index, headings[i + 1]?.index ?? index.length)
    const scope = /^\| \*\*Scope\*\* \| (.+) \|$/mu.exec(section)?.[1] ?? ''
    const range = /^ADR-(\d{4}) (?:…|through) ADR-(\d{4}), as one set$/u.exec(scope)
    const number = Number(id.slice(4))
    if (!(
      title === id + ' ' + (lifecycle === 'Accepted' ? 'acceptance' : 'rejection') + ' record' ||
      (title === 'Acceptance record' &&
        range &&
        number >= Number(range[1]) &&
        number <= Number(range[2]))
    ))
      continue
    const declarations = [
      ...section.matchAll(new RegExp('^\\| \\*\\*' + lifecycle + '\\*\\* \\| (.+) \\|$', 'gmu')),
    ]
    const by = [
      ...section.matchAll(new RegExp('^\\| \\*\\*' + lifecycle + ' by\\*\\* \\| (.+) \\|$', 'gmu')),
    ]
    if (declarations.length !== 1 || by.length !== 1)
      throw new Error('incomplete/duplicate structured INDEX decision record: ' + id)
    readDate(declarations[0][1])
    readActor(by[0][1])
    indexRecords.push(title)
  }
  return {
    id,
    lifecycle,
    decisionDate: one(dates, id + ' decision date'),
    actor: one(actors, id + ' declared actor'),
    headerDate,
    indexRecords,
  }
}

function regular(snapshot, path) {
  const entry = snapshot.entries.get(path)
  if (!entry?.bytes || entry.mode !== '100644')
    throw new Error('unavailable regular source: ' + path)
  return entry.bytes
}

/** Reviewed historical selection is read from its bound planning source, not
 * guessed from first-main occurrence or the date that happens to match. */
export function reviewedDecisionSelections(snapshot, context) {
  const design = textOf(regular(snapshot, DECISION_PLAN + 'design.md'))
  const selections = new Map()
  for (const match of design.matchAll(
    /^\| (ADR-\d{4})(?:–(ADR-\d{4}))? \| `(\d{4}-\d{2}-\d{2})` \| `([0-9a-f]{40})` \| `([^`]+)` \|$/gmu,
  )) {
    const first = Number(match[1].slice(4)),
      last = Number((match[2] ?? match[1]).slice(4))
    if (last < first || last - first > 9999) throw new Error('invalid reviewed selection range')
    for (let n = first; n <= last; n++) {
      const id = 'ADR-' + String(n).padStart(4, '0')
      if (selections.has(id)) throw new Error('duplicate reviewed transition selection: ' + id)
      selections.set(id, { revision: match[4], decisionDate: match[3], gitCommitterAt: match[5] })
    }
  }
  // D13 is historical receipt replay, never a permission to perform a bridge.
  // The exact pair commit has receipt.base as its sole parent. A main delivery
  // merge containing the same bytes cannot become another acceptance object.
  if (snapshot.entries.has(BRIDGE_PATH)) {
    const receiptBytes = regular(snapshot, BRIDGE_PATH)
    const receipt = JSON.parse(textOf(receiptBytes))
    if (
      receipt.preimage?.contract !== 'pre-registry-adr-pair-v1' ||
      !same(
        receipt.preimage.subjects?.map((s) => s.id),
        ['ADR-0023', 'ADR-0024'],
      )
    )
      throw new Error('invalid historical bridge subject binding')
    const matches = context.commitsChangingPath(snapshot.commit, BRIDGE_PATH).filter((revision) => {
      const commit = context.readCommit(revision)
      return (
        same(commit.parents, [receipt.preimage.base.value]) &&
        contentDigest(regular(context.readSnapshot(revision), BRIDGE_PATH)) ===
          contentDigest(receiptBytes)
      )
    })
    if (matches.length !== 1)
      throw new Error('missing or ambiguous exact historical pair transition')
    for (const subject of receipt.preimage.subjects) {
      if (selections.has(subject.id)) throw new Error('duplicate pair selection')
      const bytes = regular(snapshot, subject.path)
      if (contentDigest(bytes) !== subject.contentDigest)
        throw new Error('historical bridge decided bytes differ')
      selections.set(subject.id, { revision: matches[0], bridge: receipt })
    }
  }
  return selections
}

function sourceRecord(snapshot, path, selector) {
  return {
    path,
    revision: snapshot.commit,
    contentSha256: contentDigest(regular(snapshot, path)),
    selector,
  }
}

/** Observe one selected transition. An explicit conflicting message date is
 * refused; Git prose never fills a missing structural human declaration. */
function observeDecision(path, snapshot, selection, context) {
  if (!selection) throw new Error('NO_REVIEWED_TRANSITION_SELECTION')
  const bytes = regular(snapshot, path)
  const declaration = decisionDeclaration(path, bytes, regular(snapshot, DECISION_INDEX))
  const commit = context.readCommit(selection.revision)
  if (commit.parents.length !== 1)
    throw new Error('selected object is not an exact single-parent transition')
  const transition = context.readSnapshot(selection.revision)
  const predecessor = context.readSnapshot(commit.parents[0])
  if (decisionStatus(regular(predecessor, path)) !== 'Proposed')
    throw new Error('selected predecessor is not Proposed')
  const decided = regular(transition, path)
  if (contentDigest(decided) !== contentDigest(bytes))
    throw new Error('selected exact decided bytes differ')
  const declared = decisionDeclaration(path, decided, regular(transition, DECISION_INDEX))
  if (declared.decisionDate !== declaration.decisionDate || declared.actor !== declaration.actor)
    throw new Error('conflicting source/transition decision declarations')
  if (selection.decisionDate && selection.decisionDate !== declared.decisionDate)
    throw new Error('reviewed decision date differs')
  if (selection.gitCommitterAt && selection.gitCommitterAt !== commit.gitCommitterAt)
    throw new Error('reviewed encoded committer timestamp differs')
  const message = textOf(commit.message)
  const dates = [
    ...message.matchAll(
      new RegExp(
        declaration.id +
          '(?:\\s+[^\\n]{0,80}?)?\\s+(?:accepted|rejected)(?: on)?\\s+(\\d{4}-\\d{2}-\\d{2})',
        'giu',
      ),
    ),
  ].map((m) => m[1])
  if (dates.some((date) => date !== declaration.decisionDate))
    throw new Error('conflicting transition message decision date')
  const sources = []
  for (const [view, record] of [
    [snapshot, declaration],
    [transition, declared],
  ]) {
    // Even a header without a date still carries actor/lifecycle declarations.
    sources.push(sourceRecord(view, path, 'adr-decision-header-v1'))
    if (record.indexRecords.length)
      sources.push(sourceRecord(view, DECISION_INDEX, 'index-decision-record-v1'))
  }
  const distinct = [...new Map(sources.map((s) => [canonicalSerialize(s), s])).values()].sort(
    (a, b) =>
      ['path', 'revision', 'contentSha256', 'selector'].map((f) => cmp(a[f], b[f])).find(Boolean) ??
      0,
  )
  const committerUtcDateDiffers = commit.gitCommitterAt.slice(0, 10) !== declared.decisionDate
  return {
    adrId: declaration.id,
    decisionDate: declared.decisionDate,
    actor: declared.actor,
    sources: distinct,
    transition: {
      identity: local(selection.revision),
      predecessorIdentity: local(commit.parents[0]),
      contentDigest: contentDigest(decided),
      messageSha256: contentDigest(commit.message),
      gitAuthorAt: commit.gitAuthorAt,
      gitCommitterAt: commit.gitCommitterAt,
    },
    extractionRule: DECISION_RULE,
    classification: 'locally-verified',
    committerUtcDateDiffers,
    disposition: null,
  }
}

/** The disposition is reviewed human provenance, not generated authorization. */
export function decisionDivergenceDisposition(row) {
  return {
    kind: 'decision-date-git-committer-date-divergence-v1',
    decisionDate: row.decisionDate,
    committerUtcDate: row.transition.gitCommitterAt.slice(0, 10),
    authority: {
      type: 'task-contract',
      repository: 'pulse-ops-ai/secure-home-agent-platform',
      id: DECISION_PLAN + 'design.md#d123-generic-extraction-and-the-positive-historical-corpus',
    },
    rationale:
      'The agreeing structural decision records and exact transition declare ' +
      row.decisionDate +
      '; its encoded Git committer UTC date differs. This comparison establishes neither actual recording time nor human identity. The source-bound disposition requires independent manual provenance review.',
  }
}

export function auditDecisionEvidence(snapshot, context) {
  const observations = [],
    problems = []
  let selections
  try {
    selections = reviewedDecisionSelections(context.selectionSnapshot ?? snapshot, context)
  } catch (error) {
    problems.push({ id: '$.selection', reason: error.message })
    selections = new Map()
  }
  const adrPaths = [...snapshot.entries.keys()]
    .filter((path) => /^docs\/decisions\/ADR-\d{4}-.+\.md$/u.test(path))
    .sort(cmp)
  if (typeof context.prefetchCommits === 'function' && selections.size > 0) {
    try {
      context.prefetchCommits([...selections.values()].map((item) => item.revision))
    } catch {
      // Fall back to per-decision readCommit error reporting below.
    }
  }
  if (typeof context.readSnapshot?.prefetchOids === 'function' && selections.size > 0) {
    const oids = []
    for (const path of adrPaths) {
      const id = /ADR-\d{4}/u.exec(path)[0]
      const sel = selections.get(id)
      if (!sel) continue
      const sourceEntry = snapshot.entries.get(path)
      if (sourceEntry?.oid) oids.push(sourceEntry.oid)
      try {
        const commit = context.readCommit(sel.revision)
        const transition = context.readSnapshot(sel.revision)
        for (const p of [path, DECISION_INDEX]) {
          const entry = transition.entries.get(p)
          if (entry?.oid) oids.push(entry.oid)
        }
        if (commit.parents.length === 1) {
          const predecessor = context.readSnapshot(commit.parents[0])
          const entry = predecessor.entries.get(path)
          if (entry?.oid) oids.push(entry.oid)
        }
      } catch {
        // Individual decision loop below handles and reports exact errors.
      }
    }
    const indexEntry = snapshot.entries.get(DECISION_INDEX)
    if (indexEntry?.oid) oids.push(indexEntry.oid)
    try {
      context.readSnapshot.prefetchOids(oids)
    } catch {
      // Individual decision reads below surface exact errors.
    }
  }
  for (const path of adrPaths) {
    const entry = snapshot.entries.get(path)
    const id = /ADR-\d{4}/u.exec(path)[0]
    try {
      const status = decisionStatus(entry.bytes)
      if (status === 'Proposed') continue
      if (!['Accepted', 'Rejected'].includes(status))
        throw new Error('unparseable terminal lifecycle')
      const row = observeDecision(path, snapshot, selections.get(id), context)
      if (row.committerUtcDateDiffers) row.disposition = decisionDivergenceDisposition(row)
      observations.push(row)
    } catch (error) {
      problems.push({ id, reason: error.message })
    }
  }
  return {
    ok: problems.length === 0,
    observations,
    problems,
    sourceSnapshotIdentity: local(snapshot.commit),
    manualProvenance:
      'Local verification establishes exact objects, bytes and encoded Git metadata only; human authorship and disposition review remain independent manual provenance.',
  }
}

const auditCache = new WeakMap()

/** Re-observe independently: rehashing a submitted row cannot change selection,
 * source coverage, metadata, date/actor agreement, or decided-byte identity. */
export function validateDecisionEvidence(seed, manifest, context, problems) {
  const refuse = (message) =>
    problems.push({ code: 'ADV-G104', path: '$.sourceManifest.decisionEvidence', message })
  if (!Array.isArray(manifest.decisionEvidence)) {
    refuse('complete closed decisionEvidence set required')
    return
  }
  try {
    const source = context.readSnapshot(manifest.sourceSnapshotIdentity.value)
    const selectionSnapshot = context.readSnapshot(TEMPORAL_SOURCE)
    // A rehashed pre-bridge seed is not the authorized post-bridge source.
    // Reconstructed test histories must retain the same immutable receipt too.
    for (const path of BRIDGE_RECORDS) {
      if (contentDigest(regular(source, path)) !== contentDigest(regular(selectionSnapshot, path)))
        throw new Error('ADV-G110: common source must retain the consumed bridge evidence')
    }
    let audit
    const canCache =
      typeof context.readSnapshot === 'function' &&
      typeof source.commit === 'string' &&
      typeof selectionSnapshot.commit === 'string'
    const cacheKey = canCache ? `${source.commit}\0${selectionSnapshot.commit}` : undefined
    const readerCache = canCache ? auditCache.get(context.readSnapshot) : undefined
    const cached = cacheKey !== undefined ? readerCache?.get(cacheKey) : undefined
    if (
      cached &&
      cached.readCommit === context.readCommit &&
      cached.commitsChangingPath === context.commitsChangingPath
    ) {
      audit = cached.audit
    } else {
      audit = auditDecisionEvidence(source, { ...context, selectionSnapshot })
      if (canCache && cacheKey !== undefined) {
        const map = readerCache ?? new Map()
        map.set(cacheKey, {
          audit,
          readCommit: context.readCommit,
          commitsChangingPath: context.commitsChangingPath,
        })
        auditCache.set(context.readSnapshot, map)
      }
    }
    for (const problem of audit.problems) refuse(problem.id + ': ' + problem.reason)
    const expected = audit.observations
    if (!same(manifest.decisionEvidence, expected))
      refuse(
        'decision evidence differs from independently observed complete source/transition corpus',
      )
    const terminal = seed.adrs.filter((adr) => adr.acceptance)
    if (!same(terminal.map((adr) => adr.id).sort(), expected.map((row) => row.adrId).sort()))
      refuse('decision evidence coverage differs from terminal ADRs')
    for (const adr of terminal) {
      const row = expected.find((item) => item.adrId === adr.id)
      if (
        !row ||
        adr.acceptance.decisionDate !== row.decisionDate ||
        adr.acceptance.actor !== row.actor ||
        adr.acceptance.contentDigest !== row.transition.contentDigest ||
        !same(adr.acceptance.reviewedIdentity, row.transition.identity)
      )
        refuse('seed decision evidence disagrees with exact historical sources: ' + adr.id)
    }
  } catch (error) {
    refuse(error.message)
  }
}
