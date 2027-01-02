/**
 * Pure deterministic natural-language intent classification, ungranted/actuation
 * and raw-substrate refusal, and zero-guessing door catalog validation & target
 * resolution for `@secure-home/agent-home-status` (Issue #37).
 *
 * ZERO LLM calls, ZERO probabilistic heuristics, ZERO guessing on multi-door
 * ambiguity.
 */
import { PlatformResourceId, type PlatformResourceIdT } from '@secure-home/contracts'
import {
  type HomeStatusClarificationCandidate,
  type HomeStatusDoorCatalogEntry,
  type HomeStatusIntentResolution,
  type HomeStatusQuestionPolarity,
  type HomeStatusResolvedSolarMeter,
  type HomeStatusSolarMeterCatalogEntry,
} from './types.js'

/** Configuration error thrown on invalid `HomeStatusAgent` construction options. */
export class HomeStatusAgentConfigurationError extends Error {
  public constructor(message: string) {
    super(message)
    this.name = 'HomeStatusAgentConfigurationError'
  }
}

export const MAX_HOME_STATUS_QUESTION_LENGTH = 512

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])
const ALLOWED_DOOR_CATALOG_KEYS: ReadonlySet<string> = new Set([
  'doorId',
  'displayName',
  'aliases',
  'canonicalEntityIds',
])
const ALLOWED_SOLAR_METER_CATALOG_KEYS: ReadonlySet<string> = new Set([
  'meterId',
  'displayName',
  'aliases',
  'canonicalEntityIds',
])

const RAW_SUBSTRATE_ENTITY_ID_EXACT_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/
/**
 * Purely lexical Voice PE / Assist wake-word prefix stripping.
 *
 * Security invariant: wake-word detection is strictly a lexical convenience for
 * voice utterances and NEVER establishes caller identity, authentication, or
 * household authorization.
 */
const VOICE_WAKE_WORD_PREFIX_RE =
  /^(?:(?:hey|ok|okay)\s+(?:jarvis|nabu|mycroft|rhasspy))(?:\s*[,:;-]+\s*|\s+|$)/i
const RAW_HA_DOMAIN_IN_TEXT_RE =
  /\b(?:cover|binary_sensor|sensor|lock|camera|alarm_control_panel|switch|light|climate|fan|person|device_tracker|automation|script|scene|input_boolean|button|siren|zone|media_player|vacuum|valve|remote|notify|energy)\.[a-z0-9_]+\b/i
const RAW_SNAKE_SUBSTRATE_IN_TEXT_RE =
  /\b(?:[a-z][a-z0-9]*_[a-z0-9_]*\.[a-z0-9_]+|[a-z][a-z0-9_]*\.[a-z0-9]*_[a-z0-9_]*)\b/i
const NON_GARAGE_CANONICAL_ID_RE =
  /\b(?:lock|camera|alarm|siren|presence|person|thermostat|hvac|light|switch|battery|circuit|grid|utility):[a-z0-9._:-]+\b/i

const UNAMBIGUOUS_ACTUATION_RE =
  /\b(?:unlock|lock|arm|disarm|toggle|trigger|activate|deactivate|operate|raise|lower|turn\s+on|turn\s+off|switch\s+on|switch\s+off|shut\s+down|shut\s+off|power\s+off|power\s+down|set\s+(?:the\s+|my\s+)?(?:temp|temperature|thermostat|alarm|code|powerwall|battery|backup|reserve|solar|pv|inverter|mode|preference|preferences)|change\s+(?:the\s+|my\s+)?(?:pin|code|setting|settings|backup|reserve|powerwall|battery|solar|pv|inverter|mode|preference|preferences)|update\s+(?:the\s+|my\s+)?(?:backup|reserve|powerwall|battery|solar|pv|inverter|mode|preference|preferences)|adjust\s+(?:the\s+|my\s+)?(?:backup|reserve|powerwall|battery|solar|pv|inverter|mode|preference|preferences)|switch\s+(?:the\s+|my\s+)?(?:powerwall|battery|inverter)\b|(?:export|sell|send)\s+(?:the\s+|my\s+)?(?:solar|pv|power|energy|generation|surplus|battery|powerwall|pack)|(?:discharge|charge)\s+(?:the\s+|my\s+)?(?:battery|powerwall|pack)|(?:curtail|throttle|limit|cap|pause|reduce|increase|decrease)\s+(?:the\s+|my\s+)?(?:solar|pv|inverter|output|generation|energy|power)|force\s+(?:export|discharge|charge)|(?:enable|disable)\s+(?:the\s+|my\s+)?(?:grid\s+export|solar|pv|battery|powerwall|inverter|backup)|stop\s+(?:the\s+|my\s+)?(?:solar|pv|inverter|battery)|grant|revoke|delete|modify|write|execute|reboot|restart)\b/

const GERUND_ACTUATION_RE =
  /\b(?:mind|start|begin|try|keep|finish|continue|stop)\s+(?:opening|closing|shutting)\b/

const STANDALONE_CLOSE_VERB_RE = /\bclose\b(?!\s+to\b)/

const CLAUSE_LEADING_ACTION_RE = /^(?:open|close|shut|toggle|raise|lower|stop)\b/

const CLAUSE_LEADING_SINGLE_FILLERS: ReadonlySet<string> = new Set([
  'please',
  'now',
  'hey',
  'hi',
  'ok',
  'okay',
  'also',
  'just',
  'go',
  'and',
  'then',
  'so',
  'well',
])

const CLAUSE_LEADING_MULTIWORD_PREFIXES: readonly RegExp[] = Object.freeze([
  /^(?:can|could|would|will)\s+you\s+/,
  /^go\s+ahead\s+and\s+/,
  /^help\s+me\s+/,
  /^let'?s\s+/,
  /^i\s+(?:want|need)\s+(?:you\s+)?to\s+/,
  /^tell\s+(?:it|the\s+system)\s+to\s+/,
])

const EMBEDDED_OPEN_CLOSE_ACTION_RE =
  /\b(?:(?:to|and|then|so|also|just|go|please)\s+(?:open|close|shut|toggle|raise|lower)\b|(?:open|close|shut)\s+(?:it|them|my|the|all|both|that|this|garage\b|door\b|door:[a-z0-9._:-]+|(?:main|left|right|north|south|east|west|rear|back|side|detached|attached|upper|lower|second|third|single|double|small|large)\s+(?:garage|door)\b))/

const OUT_OF_SCOPE_CAPABILITY_RE =
  /\b(?:camera|cameras|webcam|video|footage|snapshot|feed|porch\s+cam|doorbell\s+cam|ring\s+cam|stream|lock|locks|locked|unlocked|deadbolt|front\s+door|back\s+door|side\s+door|patio\s+door|entry\s+door|alarm|alarms|siren|security\s+system|security\s+panel|armed|disarmed|presence|who\s+is\s+home|anyone\s+home|somebody\s+home|location|gps|tracker|occupancy|history|access\s+log|access\s+logs|audit\s+log|event\s+log|who\s+opened|when\s+was\b[^.?!\n]{0,120}\bopened|past\s+events|recent\s+activity|timeline|thermostat|hvac|temperature|heater|air\s+conditioning|light|lights|lamp|switch|outlet|plug|sprinkler|vacuum|speaker|home_w|battery_w|grid_w|soc_pct|reserve_pct|grid_export|household\s+load|home\s+load|house\s+load|energy\s+consumption|power\s+consumption|house\s+consumption|electricity\s+usage|power\s+usage|house\s+using|home\s+using|am\s+i\s+using|battery|batteries|powerwall|state\s+of\s+charge|backup\s+reserve|reserve\s+level|grid\s+import|grid\s+export|exporting|selling|net\s+metering|feed[- ]in|to\s+the\s+grid|from\s+the\s+grid|pulling\s+from\s+the\s+grid|sending\s+to\s+the\s+grid|utility|utility\s+bill|electric\s+bill|utility\s+rate|utility\s+data|ercot|tariff|electricity\s+price|energy\s+price|circuit|circuits|breaker|breakers|daily\s+total|yesterday|last\s+week|last\s+month|hourly\s+usage)\b/

const SOLAR_TOPIC_RE = /\b(?:solar|pv|photovoltaic)\b/

const SOLAR_READ_INTENT_RE =
  /\b(?:generat(?:e|ing|ion)|produc(?:e|ing|tion)|output|power|watts?|kw|kilowatts?|how\s+much|how\s+many|what(?:'s|\s+is)|check|report|show|tell|read|current|right\s+now|status|state|inspect)\b/i

const READ_STATUS_INTENT_RE =
  /\b(?:closed|shut|open|opened|opening|closing|ajar|status|state|position|check|report|show|tell|what(?:'s|\s+is)|how\s+is|inspect|read|verify|is\s+(?:my|the)\b|are\s+(?:my|the)\b|did\s+i\s+leave)\b/i

const CLOSED_POLARITY_RE = /\b(?:closed|shut)\b/i
const OPEN_POLARITY_RE = /\b(?:open|ajar)\b/i
const GENERIC_STATUS_WORDS_RE = /\b(?:status|state|position|check|report|inspect|read)\b/i

const GENERIC_CATEGORY_PHRASES: ReadonlySet<string> = new Set([
  'garage',
  'garage door',
  'garage doors',
  'door',
  'doors',
])

const GENERIC_STOPWORDS: ReadonlySet<string> = new Set([
  'garage',
  'door',
  'doors',
  'my',
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'status',
  'state',
  'position',
  'closed',
  'open',
  'opening',
  'closing',
  'check',
  'please',
  'tell',
  'me',
  'if',
  'whether',
  'what',
  'how',
])

const EXPLICIT_DOOR_QUALIFIER_TOKENS: ReadonlySet<string> = new Set([
  'left',
  'right',
  'north',
  'south',
  'east',
  'west',
  'rear',
  'back',
  'side',
  'detached',
  'attached',
  'upper',
  'lower',
  'second',
  'third',
  'bay',
  'single',
  'double',
  'small',
  'large',
  'westside',
  'eastside',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasForbiddenOwnProperty(target: object): boolean {
  for (const key of Object.getOwnPropertyNames(target)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return true
    }
  }
  return false
}

function isForbiddenPrototypeLabel(label: string): boolean {
  return FORBIDDEN_PROTOTYPE_KEYS.has(label) || FORBIDDEN_PROTOTYPE_KEYS.has(label.toLowerCase())
}

function stripLeadingClausePrefixes(clause: string): string {
  let remaining = clause.trim()
  while (remaining.length > 0) {
    let advanced = false
    for (const prefixRe of CLAUSE_LEADING_MULTIWORD_PREFIXES) {
      const match = prefixRe.exec(remaining)
      if (match !== null) {
        remaining = remaining.slice(match[0].length).trimStart()
        advanced = true
        break
      }
    }
    if (advanced) {
      continue
    }
    const firstSpace = remaining.indexOf(' ')
    if (firstSpace > 0) {
      const firstWord = remaining.slice(0, firstSpace)
      if (CLAUSE_LEADING_SINGLE_FILLERS.has(firstWord)) {
        remaining = remaining.slice(firstSpace + 1).trimStart()
        continue
      }
    }
    break
  }
  return remaining
}

function containsActuationIntent(rawLower: string): boolean {
  if (
    UNAMBIGUOUS_ACTUATION_RE.test(rawLower) ||
    GERUND_ACTUATION_RE.test(rawLower) ||
    STANDALONE_CLOSE_VERB_RE.test(rawLower) ||
    EMBEDDED_OPEN_CLOSE_ACTION_RE.test(rawLower)
  ) {
    return true
  }
  const clauses = rawLower.split(/[.?!;,]+/)
  for (const clause of clauses) {
    const stripped = stripLeadingClausePrefixes(clause)
    if (stripped.length > 0 && CLAUSE_LEADING_ACTION_RE.test(stripped)) {
      return true
    }
  }
  return false
}

function extractExplicitDoorIds(rawLower: string): readonly string[] {
  const found: string[] = []
  const re = /(?:^|[^a-z0-9._:-])(door:[a-z0-9._:-]+)/g
  let match = re.exec(rawLower)
  while (match !== null) {
    const token = match[1]?.replace(/\.+$/, '')
    if (token !== undefined && token.length > 'door:'.length) {
      found.push(token)
    }
    match = re.exec(rawLower)
  }
  return found
}

function extractExplicitSolarMeterIds(rawLower: string): readonly string[] {
  const found: string[] = []
  const re = /(?:^|[^a-z0-9._:-])(energy:[a-z0-9._:-]+)/g
  let match = re.exec(rawLower)
  while (match !== null) {
    const token = match[1]?.replace(/\.+$/, '')
    if (token !== undefined && token.length > 'energy:'.length) {
      found.push(token)
    }
    match = re.exec(rawLower)
  }
  return found
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) {
      return true
    }
  }
  return false
}

/** Detects raw device-substrate entity IDs (e.g. `cover.garage_main`) in text. */
export function containsRawSubstrateEntityId(text: string): boolean {
  return RAW_HA_DOMAIN_IN_TEXT_RE.test(text) || RAW_SNAKE_SUBSTRATE_IN_TEXT_RE.test(text)
}

/**
 * Strips a single leading Voice PE wake-word prefix (e.g. `"Hey Jarvis, "`,
 * `"Okay Nabu, "`, `"Hey Mycroft, "`) purely lexically without conferring any
 * identity, authentication, or authorization authority.
 */
export function stripLeadingWakeWordPrefix(question: string): string {
  const trimmed = question.trim()
  const match = VOICE_WAKE_WORD_PREFIX_RE.exec(trimmed)
  if (match === null) {
    return trimmed
  }
  return trimmed.slice(match[0].length).trim()
}

function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function tokenizeNormalized(normalized: string): readonly string[] {
  if (normalized.length === 0) {
    return []
  }
  return normalized.split(' ')
}

function containsWholePhrase(haystack: string, needle: string): boolean {
  if (needle.length === 0 || haystack.length === 0) {
    return false
  }
  return ` ${haystack} `.includes(` ${needle} `)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function validateCanonicalPlatformId(raw: unknown, fieldPath: string): PlatformResourceIdT {
  if (typeof raw !== 'string') {
    throw new HomeStatusAgentConfigurationError(`${fieldPath} must be a non-empty string.`)
  }
  if (FORBIDDEN_PROTOTYPE_KEYS.has(raw)) {
    throw new HomeStatusAgentConfigurationError(
      `${fieldPath} must not be a reserved JavaScript prototype key.`,
    )
  }
  if (RAW_SUBSTRATE_ENTITY_ID_EXACT_RE.test(raw) || containsRawSubstrateEntityId(raw)) {
    throw new HomeStatusAgentConfigurationError(
      `${fieldPath} must be a canonical platform resource ID, not a raw device-substrate entity ID.`,
    )
  }
  if (raw.includes('..')) {
    throw new HomeStatusAgentConfigurationError(`${fieldPath} must not contain traversal segments.`)
  }
  const parsed = PlatformResourceId.safeParse(raw)
  if (!parsed.success) {
    throw new HomeStatusAgentConfigurationError(
      `${fieldPath} must be a valid canonical PlatformResourceId.`,
    )
  }
  return parsed.data
}

/**
 * Validates and deep-freezes the configured `doorCatalog` at agent
 * construction time, rejecting raw Home Assistant entity IDs, non-garage
 * resources, prototype keys, and duplicate door identifiers fail-closed.
 */
export function validateDoorCatalog(rawCatalog: unknown): readonly HomeStatusDoorCatalogEntry[] {
  if (
    !Array.isArray(rawCatalog) ||
    rawCatalog.length === 0 ||
    hasForbiddenOwnProperty(rawCatalog)
  ) {
    throw new HomeStatusAgentConfigurationError(
      'doorCatalog must be a non-empty array of HomeStatusDoorCatalogEntry objects without prototype keys.',
    )
  }

  const seenDoorIds = new Set<string>()
  const seenDisplayNames = new Set<string>()
  const validatedEntries: HomeStatusDoorCatalogEntry[] = []

  for (let i = 0; i < rawCatalog.length; i += 1) {
    const entry: unknown = rawCatalog[i]
    const prefix = `doorCatalog[${String(i)}]`

    if (!isPlainRecord(entry) || hasForbiddenOwnProperty(entry)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix} must be a plain object without prototype keys.`,
      )
    }

    for (const key of Object.keys(entry)) {
      if (!ALLOWED_DOOR_CATALOG_KEYS.has(key)) {
        throw new HomeStatusAgentConfigurationError(`${prefix}.${key} is not a recognized field.`)
      }
    }

    const doorId = validateCanonicalPlatformId(entry['doorId'], `${prefix}.doorId`)
    if (!doorId.startsWith('door:')) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.doorId must be a canonical garage-door resource identifier starting with "door:".`,
      )
    }
    if (seenDoorIds.has(doorId)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.doorId "${doorId}" is duplicated in doorCatalog.`,
      )
    }
    seenDoorIds.add(doorId)

    const rawDisplayName = entry['displayName']
    if (typeof rawDisplayName !== 'string') {
      throw new HomeStatusAgentConfigurationError(`${prefix}.displayName must be a string.`)
    }
    const displayName = rawDisplayName.trim()
    if (
      displayName.length === 0 ||
      displayName.length > 120 ||
      isForbiddenPrototypeLabel(displayName) ||
      hasControlChars(displayName) ||
      containsRawSubstrateEntityId(displayName) ||
      RAW_SUBSTRATE_ENTITY_ID_EXACT_RE.test(displayName)
    ) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.displayName must be a safe non-empty label without prototype keys or raw substrate entity IDs.`,
      )
    }
    const normalizedDisplay = normalizePhrase(displayName)
    if (normalizedDisplay.length === 0 || seenDisplayNames.has(normalizedDisplay)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.displayName must be unique and non-empty after normalization.`,
      )
    }
    seenDisplayNames.add(normalizedDisplay)

    const rawAliases = entry['aliases']
    if (!Array.isArray(rawAliases) || hasForbiddenOwnProperty(rawAliases)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.aliases must be an array of strings without prototype keys.`,
      )
    }
    const aliases: string[] = []
    for (let j = 0; j < rawAliases.length; j += 1) {
      const rawAlias: unknown = rawAliases[j]
      if (typeof rawAlias !== 'string') {
        throw new HomeStatusAgentConfigurationError(
          `${prefix}.aliases[${String(j)}] must be a string.`,
        )
      }
      const trimmed = rawAlias.trim()
      if (
        trimmed.length === 0 ||
        trimmed.length > 120 ||
        isForbiddenPrototypeLabel(trimmed) ||
        hasControlChars(trimmed) ||
        containsRawSubstrateEntityId(trimmed) ||
        RAW_SUBSTRATE_ENTITY_ID_EXACT_RE.test(trimmed)
      ) {
        throw new HomeStatusAgentConfigurationError(
          `${prefix}.aliases[${String(j)}] must be a safe non-empty alias without prototype keys or raw substrate entity IDs.`,
        )
      }
      aliases.push(trimmed)
    }

    let canonicalEntityIds: readonly PlatformResourceIdT[] | undefined
    if (entry['canonicalEntityIds'] !== undefined) {
      const rawEntityIds = entry['canonicalEntityIds']
      if (!Array.isArray(rawEntityIds) || hasForbiddenOwnProperty(rawEntityIds)) {
        throw new HomeStatusAgentConfigurationError(
          `${prefix}.canonicalEntityIds must be an array of canonical entity PlatformResourceId strings without prototype keys.`,
        )
      }
      const deduped: PlatformResourceIdT[] = []
      const seenEntity = new Set<string>()
      for (let k = 0; k < rawEntityIds.length; k += 1) {
        const entityId = validateCanonicalPlatformId(
          rawEntityIds[k],
          `${prefix}.canonicalEntityIds[${String(k)}]`,
        )
        if (!entityId.startsWith('entity:')) {
          throw new HomeStatusAgentConfigurationError(
            `${prefix}.canonicalEntityIds[${String(k)}] must be a canonical entity resource identifier starting with "entity:".`,
          )
        }
        if (!seenEntity.has(entityId)) {
          seenEntity.add(entityId)
          deduped.push(entityId)
        }
      }
      canonicalEntityIds = Object.freeze(deduped)
    }

    validatedEntries.push(
      Object.freeze({
        doorId,
        displayName,
        aliases: Object.freeze(aliases),
        ...(canonicalEntityIds !== undefined ? { canonicalEntityIds } : {}),
      }),
    )
  }

  return Object.freeze(validatedEntries)
}

/**
 * Validates and deep-freezes an optional `solarMeterCatalog` at agent
 * construction time, rejecting raw substrate IDs, non-energy resources,
 * prototype keys, and duplicate meter IDs fail-closed.
 */
export function validateSolarMeterCatalog(
  rawCatalog: unknown,
): readonly HomeStatusSolarMeterCatalogEntry[] {
  if (rawCatalog === undefined) {
    return Object.freeze([])
  }
  if (!Array.isArray(rawCatalog) || hasForbiddenOwnProperty(rawCatalog)) {
    throw new HomeStatusAgentConfigurationError(
      'solarMeterCatalog must be an array of HomeStatusSolarMeterCatalogEntry objects without prototype keys.',
    )
  }

  const seenMeterIds = new Set<string>()
  const seenDisplayNames = new Set<string>()
  const validatedEntries: HomeStatusSolarMeterCatalogEntry[] = []

  for (let i = 0; i < rawCatalog.length; i += 1) {
    const entry: unknown = rawCatalog[i]
    const prefix = `solarMeterCatalog[${String(i)}]`

    if (!isPlainRecord(entry) || hasForbiddenOwnProperty(entry)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix} must be a plain object without prototype keys.`,
      )
    }

    for (const key of Object.keys(entry)) {
      if (!ALLOWED_SOLAR_METER_CATALOG_KEYS.has(key)) {
        throw new HomeStatusAgentConfigurationError(`${prefix}.${key} is not a recognized field.`)
      }
    }

    const meterId = validateCanonicalPlatformId(entry['meterId'], `${prefix}.meterId`)
    if (!meterId.startsWith('energy:')) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.meterId must be a canonical energy meter resource identifier starting with "energy:".`,
      )
    }
    if (seenMeterIds.has(meterId)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.meterId "${meterId}" is duplicated in solarMeterCatalog.`,
      )
    }
    seenMeterIds.add(meterId)

    const rawDisplayName = entry['displayName']
    if (typeof rawDisplayName !== 'string') {
      throw new HomeStatusAgentConfigurationError(`${prefix}.displayName must be a string.`)
    }
    const displayName = rawDisplayName.trim()
    if (
      displayName.length === 0 ||
      displayName.length > 120 ||
      isForbiddenPrototypeLabel(displayName) ||
      hasControlChars(displayName) ||
      containsRawSubstrateEntityId(displayName) ||
      RAW_SUBSTRATE_ENTITY_ID_EXACT_RE.test(displayName)
    ) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.displayName must be a safe non-empty label without prototype keys or raw substrate entity IDs.`,
      )
    }
    const normalizedDisplay = normalizePhrase(displayName)
    if (normalizedDisplay.length === 0 || seenDisplayNames.has(normalizedDisplay)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.displayName must be unique and non-empty after normalization.`,
      )
    }
    seenDisplayNames.add(normalizedDisplay)

    const rawAliases = entry['aliases']
    if (!Array.isArray(rawAliases) || hasForbiddenOwnProperty(rawAliases)) {
      throw new HomeStatusAgentConfigurationError(
        `${prefix}.aliases must be an array of strings without prototype keys.`,
      )
    }
    const aliases: string[] = []
    for (let j = 0; j < rawAliases.length; j += 1) {
      const rawAlias: unknown = rawAliases[j]
      if (typeof rawAlias !== 'string') {
        throw new HomeStatusAgentConfigurationError(
          `${prefix}.aliases[${String(j)}] must be a string.`,
        )
      }
      const trimmed = rawAlias.trim()
      if (
        trimmed.length === 0 ||
        trimmed.length > 120 ||
        isForbiddenPrototypeLabel(trimmed) ||
        hasControlChars(trimmed) ||
        containsRawSubstrateEntityId(trimmed) ||
        RAW_SUBSTRATE_ENTITY_ID_EXACT_RE.test(trimmed)
      ) {
        throw new HomeStatusAgentConfigurationError(
          `${prefix}.aliases[${String(j)}] must be a safe non-empty alias without prototype keys or raw substrate entity IDs.`,
        )
      }
      aliases.push(trimmed)
    }

    let canonicalEntityIds: readonly PlatformResourceIdT[] | undefined
    if (entry['canonicalEntityIds'] !== undefined) {
      const rawEntityIds = entry['canonicalEntityIds']
      if (!Array.isArray(rawEntityIds) || hasForbiddenOwnProperty(rawEntityIds)) {
        throw new HomeStatusAgentConfigurationError(
          `${prefix}.canonicalEntityIds must be an array of canonical entity PlatformResourceId strings without prototype keys.`,
        )
      }
      const deduped: PlatformResourceIdT[] = []
      const seenEntity = new Set<string>()
      for (let k = 0; k < rawEntityIds.length; k += 1) {
        const entityId = validateCanonicalPlatformId(
          rawEntityIds[k],
          `${prefix}.canonicalEntityIds[${String(k)}]`,
        )
        if (!entityId.startsWith('entity:')) {
          throw new HomeStatusAgentConfigurationError(
            `${prefix}.canonicalEntityIds[${String(k)}] must be a canonical entity resource identifier starting with "entity:".`,
          )
        }
        if (!seenEntity.has(entityId)) {
          seenEntity.add(entityId)
          deduped.push(entityId)
        }
      }
      canonicalEntityIds = Object.freeze(deduped)
    }

    validatedEntries.push(
      Object.freeze({
        meterId,
        displayName,
        aliases: Object.freeze(aliases),
        ...(canonicalEntityIds !== undefined ? { canonicalEntityIds } : {}),
      }),
    )
  }

  return Object.freeze(validatedEntries)
}

function detectQuestionPolarity(question: string): HomeStatusQuestionPolarity {
  const hasClosed = CLOSED_POLARITY_RE.test(question)
  const hasOpen = OPEN_POLARITY_RE.test(question)
  const hasGenericStatus = GENERIC_STATUS_WORDS_RE.test(question)

  if (hasClosed && !hasOpen && !hasGenericStatus) {
    return 'closed_check'
  }
  if (hasOpen && !hasClosed && !hasGenericStatus) {
    return 'open_check'
  }
  return 'status_query'
}

function toCandidates(
  entries: readonly HomeStatusDoorCatalogEntry[],
): readonly HomeStatusClarificationCandidate[] {
  return Object.freeze(
    entries.map((entry) =>
      Object.freeze({
        doorId: entry.doorId,
        displayName: entry.displayName,
      }),
    ),
  )
}

function buildUniqueDistinguishingTokens(
  doorCatalog: readonly HomeStatusDoorCatalogEntry[],
): ReadonlyMap<string, HomeStatusDoorCatalogEntry> {
  const tokenOwners = new Map<string, Set<HomeStatusDoorCatalogEntry>>()

  for (const entry of doorCatalog) {
    const sources = [entry.displayName, ...entry.aliases]
    for (const source of sources) {
      for (const token of tokenizeNormalized(normalizePhrase(source))) {
        if (token.length < 2 || GENERIC_STOPWORDS.has(token)) {
          continue
        }
        let owners = tokenOwners.get(token)
        if (owners === undefined) {
          owners = new Set<HomeStatusDoorCatalogEntry>()
          tokenOwners.set(token, owners)
        }
        owners.add(entry)
      }
    }
  }

  const unique = new Map<string, HomeStatusDoorCatalogEntry>()
  for (const [token, owners] of tokenOwners.entries()) {
    if (owners.size === 1) {
      const onlyOwner = [...owners][0]
      if (onlyOwner !== undefined) {
        unique.set(token, onlyOwner)
      }
    }
  }
  return unique
}

function extractDoorTokens(entry: HomeStatusDoorCatalogEntry): ReadonlySet<string> {
  const tokens = new Set<string>()
  for (const source of [entry.displayName, ...entry.aliases]) {
    for (const token of tokenizeNormalized(normalizePhrase(source))) {
      tokens.add(token)
    }
  }
  return tokens
}

function matchDoorsDeterministically(
  rawLower: string,
  normalizedQuestion: string,
  doorCatalog: readonly HomeStatusDoorCatalogEntry[],
): readonly HomeStatusDoorCatalogEntry[] {
  const matched = new Set<HomeStatusDoorCatalogEntry>()

  // 1. Exact canonical `door:*` resource ID match in raw text.
  for (const entry of doorCatalog) {
    const idRe = new RegExp(`(?:^|[^a-z0-9._:-])${escapeRegExp(entry.doorId)}(?:$|[^a-z0-9._:-])`)
    if (idRe.test(rawLower)) {
      matched.add(entry)
    }
  }

  // 2. Non-generic displayName or alias phrase match.
  for (const entry of doorCatalog) {
    const phrases = [normalizePhrase(entry.displayName), ...entry.aliases.map(normalizePhrase)]
    const phraseMatched = phrases.some(
      (phrase) =>
        phrase.length > 0 &&
        !GENERIC_CATEGORY_PHRASES.has(phrase) &&
        containsWholePhrase(normalizedQuestion, phrase),
    )
    if (phraseMatched) {
      matched.add(entry)
    }
  }

  // 3. Unique distinguishing token match (excluding "left open" / "left closed" verb phrases).
  //    Unioned with steps 1 & 2 so compound questions like "Are the left and
  //    right garage doors closed?" detect BOTH doors and refuse to guess.
  const sanitizedForTokens = normalizedQuestion.replace(
    /\bleft\s+(?:open|closed|ajar|unlocked|unclosed)\b/g,
    ' ',
  )
  const questionTokens = new Set(tokenizeNormalized(sanitizedForTokens))
  const uniqueTokens = buildUniqueDistinguishingTokens(doorCatalog)
  for (const token of questionTokens) {
    const owner = uniqueTokens.get(token)
    if (owner !== undefined) {
      matched.add(owner)
    }
  }

  // Preserve deterministic catalog ordering.
  return doorCatalog.filter((entry) => matched.has(entry))
}

function extractSolarMeterTokens(entry: HomeStatusSolarMeterCatalogEntry): ReadonlySet<string> {
  const tokens = new Set<string>()
  for (const source of [entry.displayName, ...entry.aliases]) {
    for (const token of tokenizeNormalized(normalizePhrase(source))) {
      tokens.add(token)
    }
  }
  return tokens
}

function toSolarCandidates(
  entries: readonly HomeStatusSolarMeterCatalogEntry[],
): readonly HomeStatusResolvedSolarMeter[] {
  return Object.freeze(
    entries.map((entry) =>
      Object.freeze({
        meterId: entry.meterId,
        displayName: entry.displayName,
      }),
    ),
  )
}

function matchSolarMetersDeterministically(
  rawLower: string,
  normalizedQuestion: string,
  solarMeterCatalog: readonly HomeStatusSolarMeterCatalogEntry[],
): readonly HomeStatusSolarMeterCatalogEntry[] {
  const matched = new Set<HomeStatusSolarMeterCatalogEntry>()
  const genericSolarPhrases = new Set(['solar', 'solar array', 'solar panels', 'pv'])

  for (const entry of solarMeterCatalog) {
    const idRe = new RegExp(`(?:^|[^a-z0-9._:-])${escapeRegExp(entry.meterId)}(?:$|[^a-z0-9._:-])`)
    if (idRe.test(rawLower)) {
      matched.add(entry)
    }
  }

  for (const entry of solarMeterCatalog) {
    const phrases = [normalizePhrase(entry.displayName), ...entry.aliases.map(normalizePhrase)]
    if (
      phrases.some(
        (phrase) =>
          phrase.length > 0 &&
          !genericSolarPhrases.has(phrase) &&
          containsWholePhrase(normalizedQuestion, phrase),
      )
    ) {
      matched.add(entry)
    }
  }

  return solarMeterCatalog.filter((entry) => matched.has(entry))
}

/**
 * Pure deterministic natural-language intent classifier and resource resolver
 * (ZERO LLM calls, ZERO guessing).
 */
export function resolveHomeStatusIntent(
  question: unknown,
  doorCatalog: readonly HomeStatusDoorCatalogEntry[],
  solarMeterCatalog: readonly HomeStatusSolarMeterCatalogEntry[] = [],
): HomeStatusIntentResolution {
  if (typeof question !== 'string') {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'invalid_question' as const,
    })
  }

  const trimmed = question.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_HOME_STATUS_QUESTION_LENGTH ||
    hasControlChars(trimmed)
  ) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'invalid_question' as const,
    })
  }

  const originalLower = trimmed.toLowerCase()

  // 1. Refuse raw Home Assistant / substrate entity IDs immediately (before any
  //    lexical wake-word normalization).
  if (
    containsRawSubstrateEntityId(originalLower) ||
    RAW_SUBSTRATE_ENTITY_ID_EXACT_RE.test(originalLower)
  ) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'raw_substrate_identifier' as const,
    })
  }

  // Purely lexical Voice PE wake-word prefix stripping (NEVER identity/authz).
  const effectiveQuestion = stripLeadingWakeWordPrefix(trimmed)
  if (effectiveQuestion.length === 0) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'out_of_scope_intent' as const,
    })
  }

  const rawLower = effectiveQuestion.toLowerCase()

  // 1b. Re-check exact raw substrate entity-ID grammar after wake-word stripping
  //     so utterances such as "Hey Jarvis, garage.closed" fail closed.
  if (containsRawSubstrateEntityId(rawLower) || RAW_SUBSTRATE_ENTITY_ID_EXACT_RE.test(rawLower)) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'raw_substrate_identifier' as const,
    })
  }

  // 2. Refuse non-garage/non-solar canonical IDs (lock:*, camera:*, battery:*, etc.).
  if (NON_GARAGE_CANONICAL_ID_RE.test(rawLower)) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'out_of_scope_capability' as const,
    })
  }

  // 3. Refuse actuation requests (garage door actuation AND battery/solar controls).
  if (containsActuationIntent(rawLower)) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'actuation_not_granted' as const,
    })
  }

  // 4. Refuse ungranted household/energy capabilities (cameras, locks, alarms,
  //    presence, history, HVAC, household load, battery SOC, grid, utility bills, circuits).
  if (OUT_OF_SCOPE_CAPABILITY_RE.test(rawLower)) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'out_of_scope_capability' as const,
    })
  }

  const normalizedQuestion = normalizePhrase(effectiveQuestion)
  const explicitDoorIds = extractExplicitDoorIds(rawLower)
  const explicitSolarIds = extractExplicitSolarMeterIds(rawLower)
  const matchedDoors = matchDoorsDeterministically(rawLower, normalizedQuestion, doorCatalog)
  const mentionsGarage = /\bgarage\b/.test(normalizedQuestion)
  const mentionsSolar = SOLAR_TOPIC_RE.test(normalizedQuestion) || explicitSolarIds.length > 0

  // Refuse mixed garage + solar prompts rather than silently answering only half.
  if (mentionsSolar && (mentionsGarage || explicitDoorIds.length > 0 || matchedDoors.length > 0)) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'out_of_scope_intent' as const,
    })
  }

  // 5a. Solar generation read intent (profile grant checked fail-closed in HomeStatusAgent.ask).
  if (mentionsSolar && SOLAR_READ_INTENT_RE.test(rawLower)) {
    const configuredMeterIds = new Set(solarMeterCatalog.map((entry) => entry.meterId))
    if (explicitSolarIds.some((id) => !configuredMeterIds.has(id))) {
      return Object.freeze({
        kind: 'query_solar' as const,
        clarificationReason: 'unmatched_qualifier' as const,
        candidateMeters: toSolarCandidates(solarMeterCatalog),
      })
    }

    const matchedMeters = matchSolarMetersDeterministically(
      rawLower,
      normalizedQuestion,
      solarMeterCatalog,
    )
    if (matchedMeters.length === 1 && matchedMeters[0] !== undefined) {
      return Object.freeze({
        kind: 'query_solar' as const,
        meter: matchedMeters[0],
      })
    }
    if (matchedMeters.length > 1) {
      return Object.freeze({
        kind: 'query_solar' as const,
        clarificationReason: 'multiple_meters_matched' as const,
        candidateMeters: toSolarCandidates(matchedMeters),
      })
    }
    if (solarMeterCatalog.length === 1 && solarMeterCatalog[0] !== undefined) {
      const soleMeter = solarMeterCatalog[0]
      const soleMeterTokens = extractSolarMeterTokens(soleMeter)
      const sanitizedSolarForQualifiers = normalizedQuestion.replace(/\bright\s+now\b/g, ' ')
      for (const token of tokenizeNormalized(sanitizedSolarForQualifiers)) {
        if (EXPLICIT_DOOR_QUALIFIER_TOKENS.has(token) && !soleMeterTokens.has(token)) {
          return Object.freeze({
            kind: 'query_solar' as const,
            clarificationReason: 'unmatched_qualifier' as const,
            candidateMeters: toSolarCandidates(solarMeterCatalog),
          })
        }
      }
      return Object.freeze({
        kind: 'query_solar' as const,
        meter: soleMeter,
      })
    }
    if (solarMeterCatalog.length > 1) {
      return Object.freeze({
        kind: 'query_solar' as const,
        clarificationReason: 'multiple_meters_configured' as const,
        candidateMeters: toSolarCandidates(solarMeterCatalog),
      })
    }
    // Zero solar meters configured — return query_solar without meter so Gate 2
    // checks profile tool grant first (v1.0.0 refuses as profile_tool_not_granted).
    return Object.freeze({
      kind: 'query_solar' as const,
    })
  }

  const configuredDoorIds = new Set(doorCatalog.map((entry) => entry.doorId))
  const hasReadIntent = READ_STATUS_INTENT_RE.test(rawLower)

  // 5b. Require a positive garage-door status query intent.
  if (
    (!mentionsGarage && matchedDoors.length === 0 && explicitDoorIds.length === 0) ||
    !hasReadIntent
  ) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'out_of_scope_intent' as const,
    })
  }

  // 6. Never silently fall back or substitute when the caller explicitly names
  //    an unconfigured canonical `door:*` resource identifier.
  if (explicitDoorIds.some((id) => !configuredDoorIds.has(id))) {
    return Object.freeze({
      kind: 'clarification_needed' as const,
      reason: 'unmatched_qualifier' as const,
      candidateDoors: toCandidates(doorCatalog),
    })
  }

  const polarity = detectQuestionPolarity(rawLower)

  // 7. Multi-door non-guessing target resolution.
  if (matchedDoors.length === 1) {
    const target = matchedDoors[0]
    if (target !== undefined) {
      return Object.freeze({
        kind: 'query_door' as const,
        polarity,
        door: target,
      })
    }
  }

  if (matchedDoors.length > 1) {
    return Object.freeze({
      kind: 'clarification_needed' as const,
      reason: 'multiple_doors_matched' as const,
      candidateDoors: toCandidates(matchedDoors),
    })
  }

  // Zero explicit door matches:
  if (doorCatalog.length > 1) {
    return Object.freeze({
      kind: 'clarification_needed' as const,
      reason: 'multiple_doors_configured' as const,
      candidateDoors: toCandidates(doorCatalog),
    })
  }

  // Single-door catalog: verify the user did not name a conflicting directional
  // qualifier (e.g. "left garage door" when only "Main garage door" exists).
  const soleDoor = doorCatalog[0]
  if (soleDoor === undefined) {
    return Object.freeze({
      kind: 'refused_ungranted' as const,
      refusalReason: 'out_of_scope_intent' as const,
    })
  }

  const sanitizedForQualifiers = normalizedQuestion.replace(
    /\bleft\s+(?:open|closed|ajar|unlocked|unclosed)\b/g,
    ' ',
  )
  const soleDoorTokens = extractDoorTokens(soleDoor)
  for (const token of tokenizeNormalized(sanitizedForQualifiers)) {
    if (EXPLICIT_DOOR_QUALIFIER_TOKENS.has(token) && !soleDoorTokens.has(token)) {
      return Object.freeze({
        kind: 'clarification_needed' as const,
        reason: 'unmatched_qualifier' as const,
        candidateDoors: toCandidates(doorCatalog),
      })
    }
  }

  return Object.freeze({
    kind: 'query_door' as const,
    polarity,
    door: soleDoor,
  })
}
