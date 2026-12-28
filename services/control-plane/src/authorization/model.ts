/**
 * Versioned canonical household OpenFGA authorization model artifact,
 * injective OpenFGA subject/object reference encoders, and closed action
 * classification catalog (Issue #33, ADR-0004, ADR-0005, ADR-0008, ADR-0009).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type ActionCapabilityT,
  type HouseholdResourceKindT,
  type PrincipalTypeT,
  type ResourceSensitivityT,
} from '@secure-home/contracts'

import {
  type ParsedFgaModel,
  parseFgaModelDsl,
  validateHouseholdModelInvariants,
} from './fga-model-validator.js'

export const HOUSEHOLD_AUTHORIZATION_MODEL_ID = 'household-authorization-model' as const
export const HOUSEHOLD_AUTHORIZATION_MODEL_VERSION = '1.0.0' as const

const here = dirname(fileURLToPath(import.meta.url))
export const HOUSEHOLD_MODEL_FGA_PATH = join(here, 'household-model.fga')

/**
 * Canonical OpenFGA `schema 1.1` household authorization model DSL (`1.0.0`).
 *
 * Verified byte-for-byte against `household-model.fga` in automated tests so
 * compiled `dist/` artifacts carry the exact canonical model without requiring
 * non-TypeScript asset copying during `tsc`.
 */
export const HOUSEHOLD_MODEL_DSL = `# Canonical Household Relationship Authorization Model
# Model ID: household-authorization-model
# Model Version: 1.0.0
# Governed by: ADR-0004, ADR-0005, ADR-0008, ADR-0009 (GitHub Issue #33)
#
# Invariants:
# - Distinct principal types: \`user\`, \`service\`, \`agent\` (never collapsed).
# - Explicit agent delegation (\`agent#delegated_to\` -> \`user\`) and operation-
#   scoped capability authorization (\`capability_class#can_invoke_read\`,
#   \`can_invoke_actuate_safe\`, \`can_invoke_actuate_dangerous\`, unioned as
#   \`can_invoke_capability\`).
# - Provider-neutral household resource hierarchy (\`home\` -> \`area\` -> \`device\`
#   -> \`entity\`) with zero coarse edge/route types and zero public wildcards.
# - Time-bounded guest and delegated windows enforced via \`not_expired\`
#   (\`requested_at < expires_at\`, strictly fail-closed at and after expiry).
# - Autonomous agents (\`autonomous_reader\`) and unprivileged \`guest\` principals
#   never inherit \`can_read_sensitive\`, \`can_read_high_risk\`,
#   \`can_actuate_safe\`, or \`can_actuate_dangerous\`.

model
  schema 1.1

type user

type service

type capability_class
  relations
    define can_invoke_read: [agent, agent with not_expired, service, service with not_expired]
    define can_invoke_actuate_safe: [agent, agent with not_expired, service, service with not_expired]
    define can_invoke_actuate_dangerous: [agent, agent with not_expired]
    define can_invoke_capability: can_invoke_read or can_invoke_actuate_safe or can_invoke_actuate_dangerous

type agent
  relations
    define delegated_to: [user, user with not_expired]
    define can_act_for: delegated_to

type home
  relations
    define owner: [user]
    define member: [user] or owner
    define guest: [user with not_expired]
    define local_automation: [service, service with not_expired]
    define autonomous_reader: [agent, agent with not_expired]
    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader
    define can_read_sensitive: member
    define can_read_high_risk: owner
    define can_actuate_safe: member or local_automation
    define can_actuate_dangerous: owner

type area
  relations
    define parent_home: [home]
    define owner: [user] or owner from parent_home
    define member: [user] or owner or member from parent_home
    define guest: [user with not_expired] or guest from parent_home
    define sensitive_reader: [user, user with not_expired, service, service with not_expired]
    define local_automation: [service, service with not_expired] or local_automation from parent_home
    define autonomous_reader: [agent, agent with not_expired] or autonomous_reader from parent_home
    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader
    define can_read_sensitive: member or sensitive_reader
    define can_read_high_risk: owner
    define can_actuate_safe: member or local_automation
    define can_actuate_dangerous: owner

type device
  relations
    define parent_home: [home]
    define parent_area: [area]
    define capability_class: [capability_class]
    define owner: [user] or owner from parent_area or owner from parent_home
    define member: [user] or owner or member from parent_area or member from parent_home
    define guest: [user with not_expired] or guest from parent_area or guest from parent_home
    define sensitive_reader: [user, user with not_expired, service, service with not_expired] or sensitive_reader from parent_area
    define high_risk_reader: [user, user with not_expired]
    define local_automation: [service, service with not_expired] or local_automation from parent_area or local_automation from parent_home
    define autonomous_reader: [agent, agent with not_expired] or autonomous_reader from parent_area or autonomous_reader from parent_home
    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader
    define can_read_sensitive: member or sensitive_reader
    define can_read_high_risk: owner or high_risk_reader
    define can_actuate_safe: member or local_automation
    define can_actuate_dangerous: owner

type entity
  relations
    define parent_home: [home]
    define parent_area: [area]
    define parent_device: [device]
    define capability_class: [capability_class]
    define owner: [user] or owner from parent_device or owner from parent_area or owner from parent_home
    define member: [user] or owner or member from parent_device or member from parent_area or member from parent_home
    define guest: [user with not_expired] or guest from parent_device or guest from parent_area or guest from parent_home
    define sensitive_reader: [user, user with not_expired, service, service with not_expired] or sensitive_reader from parent_device or sensitive_reader from parent_area
    define high_risk_reader: [user, user with not_expired] or high_risk_reader from parent_device
    define local_automation: [service, service with not_expired] or local_automation from parent_device or local_automation from parent_area or local_automation from parent_home
    define autonomous_reader: [agent, agent with not_expired] or autonomous_reader from parent_device or autonomous_reader from parent_area or autonomous_reader from parent_home
    define can_read_nonsensitive: member or guest or local_automation or autonomous_reader
    define can_read_sensitive: member or sensitive_reader
    define can_read_high_risk: owner or high_risk_reader
    define can_actuate_safe: member or local_automation
    define can_actuate_dangerous: owner

condition not_expired(requested_at: timestamp, expires_at: timestamp) {
  requested_at < expires_at
}
`

let cachedParsedModel: ParsedFgaModel | undefined

/**
 * Reads `household-model.fga` directly from disk.
 */
export function readHouseholdModelFgaFile(filePath: string = HOUSEHOLD_MODEL_FGA_PATH): string {
  return readFileSync(filePath, 'utf8')
}

/**
 * Parses and validates the canonical household OpenFGA `schema 1.1` model once
 * and returns the frozen `ParsedFgaModel` AST.
 */
export function getParsedHouseholdModel(): ParsedFgaModel {
  if (cachedParsedModel === undefined) {
    const parsed = parseFgaModelDsl(HOUSEHOLD_MODEL_DSL)
    validateHouseholdModelInvariants(parsed)
    cachedParsedModel = parsed
  }
  return cachedParsedModel
}

const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u0020\u007f]/

const STRICT_ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31
    case 4:
    case 6:
    case 9:
    case 11:
      return 30
    case 2:
      return isLeapYear(year) ? 29 : 28
    default:
      return 0
  }
}

/**
 * Strictly parses an RFC 3339 / ISO-8601 UTC or offset datetime into epoch
 * milliseconds, rejecting JavaScript `Date.parse` calendar rollovers (such as
 * `2026-02-31T12:00:00Z` or `2026-02-29T12:00:00Z`).
 */
export function parseStrictIsoTimestampMs(raw: string): number | undefined {
  const match = STRICT_ISO_DATETIME_RE.exec(raw)
  if (match === null) {
    return undefined
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const fracRaw = match[7]
  const tzRaw = match[8]
  const tzSign = match[9]
  const tzHourRaw = match[10]
  const tzMinRaw = match[11]

  if (month < 1 || month > 12) return undefined
  const maxDay = daysInMonth(year, month)
  if (day < 1 || day > maxDay) return undefined
  if (hour < 0 || hour > 23) return undefined
  if (minute < 0 || minute > 59) return undefined
  if (second < 0 || second > 59) return undefined

  let ms = 0
  if (fracRaw !== undefined) {
    ms = Number(fracRaw.slice(0, 3).padEnd(3, '0'))
  }

  let tzOffsetMs = 0
  if (tzRaw !== 'Z') {
    const tzHour = Number(tzHourRaw)
    const tzMin = Number(tzMinRaw)
    if (tzHour < 0 || tzHour > 23 || tzMin < 0 || tzMin > 59) {
      return undefined
    }
    const sign = tzSign === '+' ? 1 : -1
    tzOffsetMs = sign * (tzHour * 60 + tzMin) * 60_000
  }

  const epochMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - tzOffsetMs
  return Number.isFinite(epochMs) ? epochMs : undefined
}

/**
 * Injective, OpenFGA-safe segment encoder.
 *
 * OpenFGA reserves `:`, `#`, `@`, `*`, and whitespace as structural tuple
 * delimiters/wildcards. Percent-encoding `%`, `:`, `#`, `@`, and `*` preserves
 * a 1-to-1 collision-free bijection between platform identifiers (e.g.
 * `door:garage-main`, `user:homeowner`, or a literal `*`) and OpenFGA
 * object/user IDs so two distinct subjects or resources can never alias to the
 * same OpenFGA ref or spoof a wildcard grant (`user:*`).
 */
export function encodeFgaId(raw: string): string {
  if (raw.length === 0 || CONTROL_OR_WHITESPACE_RE.test(raw)) {
    throw new Error('OpenFGA identifier cannot be empty or contain control/whitespace characters')
  }
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '%') {
      out += '%25'
    } else if (ch === ':') {
      out += '%3A'
    } else if (ch === '#') {
      out += '%23'
    } else if (ch === '@') {
      out += '%40'
    } else if (ch === '*') {
      out += '%2A'
    } else {
      out += ch
    }
  }
  return out
}

/**
 * Single-pass exact inverse of `encodeFgaId`.
 */
export function decodeFgaId(encoded: string): string {
  let out = ''
  for (let i = 0; i < encoded.length; i += 1) {
    if (encoded[i] === '%' && i + 2 < encoded.length) {
      const hex = encoded.slice(i + 1, i + 3)
      if (hex === '25') {
        out += '%'
        i += 2
        continue
      }
      if (hex === '3A') {
        out += ':'
        i += 2
        continue
      }
      if (hex === '23') {
        out += '#'
        i += 2
        continue
      }
      if (hex === '40') {
        out += '@'
        i += 2
        continue
      }
      if (hex === '2A') {
        out += '*'
        i += 2
        continue
      }
    }
    out += encoded[i] ?? ''
  }
  return out
}

export function fgaPrincipalRef(principalType: PrincipalTypeT, sub: string): string {
  return `${principalType}:${encodeFgaId(sub)}`
}

export function fgaUserRef(sub: string): string {
  return fgaPrincipalRef('user', sub)
}

export function fgaServiceRef(sub: string): string {
  return fgaPrincipalRef('service', sub)
}

export function fgaAgentRef(sub: string): string {
  return fgaPrincipalRef('agent', sub)
}

export function fgaResourceRef(kind: HouseholdResourceKindT, id: string): string {
  return `${kind}:${encodeFgaId(id)}`
}

export function fgaHomeRef(id: string): string {
  return fgaResourceRef('home', id)
}

export function fgaAreaRef(id: string): string {
  return fgaResourceRef('area', id)
}

export function fgaDeviceRef(id: string): string {
  return fgaResourceRef('device', id)
}

export function fgaEntityRef(id: string): string {
  return fgaResourceRef('entity', id)
}

export function fgaCapabilityClassRef(id: string): string {
  return fgaResourceRef('capability_class', id)
}

export interface ParsedFgaRef {
  readonly type: string
  readonly id: string
  readonly isWildcard: boolean
  readonly relation?: string
}

const FGA_TYPE_IDENT_RE = /^[a-z][a-z0-9_]*$/

/**
 * Parses an OpenFGA object or user reference of the form `<type>:<id>`,
 * `<type>:*`, or `<type>:<id>#<relation>` while strictly rejecting malformed,
 * multi-colon, or embedded-wildcard identifiers.
 */
export function parseFgaRef(ref: string): ParsedFgaRef {
  if (ref.length === 0 || CONTROL_OR_WHITESPACE_RE.test(ref)) {
    throw new Error('Malformed OpenFGA reference: empty or contains whitespace/control characters')
  }
  const firstColon = ref.indexOf(':')
  if (firstColon <= 0 || ref.indexOf(':', firstColon + 1) !== -1) {
    throw new Error(`Malformed OpenFGA reference "${ref}": expected exactly one ":"`)
  }
  const type = ref.slice(0, firstColon)
  if (!FGA_TYPE_IDENT_RE.test(type)) {
    throw new Error(`Malformed OpenFGA reference "${ref}": invalid type "${type}"`)
  }

  const remainder = ref.slice(firstColon + 1)
  if (remainder === '*') {
    return Object.freeze({ type, id: '*', isWildcard: true })
  }
  if (remainder.includes('*')) {
    throw new Error(`Malformed OpenFGA reference "${ref}": unescaped "*" is forbidden in id`)
  }

  const hashIndex = remainder.indexOf('#')
  if (hashIndex === -1) {
    if (remainder.length === 0 || remainder.includes('@')) {
      throw new Error(`Malformed OpenFGA reference "${ref}": invalid id`)
    }
    return Object.freeze({ type, id: remainder, isWildcard: false })
  }

  if (remainder.indexOf('#', hashIndex + 1) !== -1) {
    throw new Error(`Malformed OpenFGA reference "${ref}": multiple "#" characters`)
  }
  const id = remainder.slice(0, hashIndex)
  const relation = remainder.slice(hashIndex + 1)
  if (id.length === 0 || id.includes('@') || !FGA_TYPE_IDENT_RE.test(relation)) {
    throw new Error(`Malformed OpenFGA reference "${ref}": invalid userset format`)
  }
  return Object.freeze({ type, id, isWildcard: false, relation })
}

export type HouseholdOperationKind = 'read' | 'actuate_safe' | 'actuate_dangerous'

export interface HouseholdActionSpec {
  readonly action: ActionCapabilityT
  readonly operationKind: HouseholdOperationKind
  readonly minimumSensitivity: ResourceSensitivityT
  readonly requiredCapabilityClass: string
}

export const SENSITIVITY_LEVEL: Readonly<Record<ResourceSensitivityT, number>> = Object.freeze({
  'non-sensitive': 0,
  'household-sensitive': 1,
  'high-risk': 2,
})

const CAPABILITY_SENSITIVITY_FLOOR: ReadonlyMap<string, ResourceSensitivityT> = new Map<
  string,
  ResourceSensitivityT
>([
  ['capability:garage_door', 'household-sensitive'],
  ['capability:lock', 'household-sensitive'],
  ['capability:alarm', 'household-sensitive'],
  ['capability:camera', 'high-risk'],
  ['capability:presence', 'household-sensitive'],
  ['capability:access_history', 'high-risk'],
  ['capability:climate', 'non-sensitive'],
  ['capability:lighting', 'non-sensitive'],
  ['capability:sensor', 'non-sensitive'],
  ['capability:energy_telemetry', 'non-sensitive'],
])

const ACTION_ENTRIES: readonly HouseholdActionSpec[] = [
  {
    action: 'household.garage.read',
    operationKind: 'read',
    minimumSensitivity: 'household-sensitive',
    requiredCapabilityClass: 'capability:garage_door',
  },
  {
    action: 'household.garage.close',
    operationKind: 'actuate_safe',
    minimumSensitivity: 'household-sensitive',
    requiredCapabilityClass: 'capability:garage_door',
  },
  {
    action: 'household.garage.open',
    operationKind: 'actuate_dangerous',
    minimumSensitivity: 'high-risk',
    requiredCapabilityClass: 'capability:garage_door',
  },
  {
    action: 'household.lock.read',
    operationKind: 'read',
    minimumSensitivity: 'household-sensitive',
    requiredCapabilityClass: 'capability:lock',
  },
  {
    action: 'household.lock.lock',
    operationKind: 'actuate_safe',
    minimumSensitivity: 'household-sensitive',
    requiredCapabilityClass: 'capability:lock',
  },
  {
    action: 'household.lock.unlock',
    operationKind: 'actuate_dangerous',
    minimumSensitivity: 'high-risk',
    requiredCapabilityClass: 'capability:lock',
  },
  {
    action: 'household.alarm.read',
    operationKind: 'read',
    minimumSensitivity: 'household-sensitive',
    requiredCapabilityClass: 'capability:alarm',
  },
  {
    action: 'household.alarm.arm',
    operationKind: 'actuate_safe',
    minimumSensitivity: 'household-sensitive',
    requiredCapabilityClass: 'capability:alarm',
  },
  {
    action: 'household.alarm.disarm',
    operationKind: 'actuate_dangerous',
    minimumSensitivity: 'high-risk',
    requiredCapabilityClass: 'capability:alarm',
  },
  {
    action: 'household.camera.read',
    operationKind: 'read',
    minimumSensitivity: 'high-risk',
    requiredCapabilityClass: 'capability:camera',
  },
  {
    action: 'household.presence.read',
    operationKind: 'read',
    minimumSensitivity: 'household-sensitive',
    requiredCapabilityClass: 'capability:presence',
  },
  {
    action: 'household.access_history.read',
    operationKind: 'read',
    minimumSensitivity: 'high-risk',
    requiredCapabilityClass: 'capability:access_history',
  },
  {
    action: 'household.sensor.read',
    operationKind: 'read',
    minimumSensitivity: 'non-sensitive',
    requiredCapabilityClass: 'capability:sensor',
  },
  {
    action: 'household.lighting.read',
    operationKind: 'read',
    minimumSensitivity: 'non-sensitive',
    requiredCapabilityClass: 'capability:lighting',
  },
  {
    action: 'household.lighting.control',
    operationKind: 'actuate_safe',
    minimumSensitivity: 'non-sensitive',
    requiredCapabilityClass: 'capability:lighting',
  },
  {
    action: 'household.climate.read',
    operationKind: 'read',
    minimumSensitivity: 'non-sensitive',
    requiredCapabilityClass: 'capability:climate',
  },
  {
    action: 'household.climate.adjust',
    operationKind: 'actuate_safe',
    minimumSensitivity: 'non-sensitive',
    requiredCapabilityClass: 'capability:climate',
  },
  {
    action: 'household.energy.solar.read',
    operationKind: 'read',
    minimumSensitivity: 'non-sensitive',
    requiredCapabilityClass: 'capability:energy_telemetry',
  },
]

/**
 * Prototype-safe closed catalog mapping dotted household actions to their
 * operation kind, mandatory minimum sensitivity floor, and required capability
 * class. Any action absent from this catalog fails closed as
 * `unclassified_capability` (ADR-0009).
 */
export const HOUSEHOLD_ACTION_CATALOG: ReadonlyMap<string, HouseholdActionSpec> = new Map(
  ACTION_ENTRIES.map((entry) => [entry.action, Object.freeze(entry)]),
)

export function resolveEffectiveSensitivity(
  declared: ResourceSensitivityT,
  actionMinimum: ResourceSensitivityT,
  capabilityClasses?: string | readonly string[],
): ResourceSensitivityT {
  let effective: ResourceSensitivityT =
    SENSITIVITY_LEVEL[declared] >= SENSITIVITY_LEVEL[actionMinimum] ? declared : actionMinimum
  const classes =
    capabilityClasses === undefined
      ? []
      : typeof capabilityClasses === 'string'
        ? [capabilityClasses]
        : capabilityClasses
  for (const cls of classes) {
    const floor = CAPABILITY_SENSITIVITY_FLOOR.get(cls)
    if (floor !== undefined && SENSITIVITY_LEVEL[floor] > SENSITIVITY_LEVEL[effective]) {
      effective = floor
    }
  }
  return effective
}

export type HouseholdAccessRelation =
  | 'can_read_nonsensitive'
  | 'can_read_sensitive'
  | 'can_read_high_risk'
  | 'can_actuate_safe'
  | 'can_actuate_dangerous'

export type CapabilityInvocationRelation =
  'can_invoke_read' | 'can_invoke_actuate_safe' | 'can_invoke_actuate_dangerous'

export function resolveCapabilityInvocationRelation(
  operationKind: HouseholdOperationKind,
): CapabilityInvocationRelation {
  if (operationKind === 'actuate_dangerous') {
    return 'can_invoke_actuate_dangerous'
  }
  if (operationKind === 'actuate_safe') {
    return 'can_invoke_actuate_safe'
  }
  return 'can_invoke_read'
}

export function resolveTargetRelation(
  operationKind: HouseholdOperationKind,
  effectiveSensitivity: ResourceSensitivityT,
): HouseholdAccessRelation {
  if (operationKind === 'actuate_dangerous') {
    return 'can_actuate_dangerous'
  }
  if (operationKind === 'actuate_safe') {
    return 'can_actuate_safe'
  }
  if (effectiveSensitivity === 'high-risk') {
    return 'can_read_high_risk'
  }
  if (effectiveSensitivity === 'household-sensitive') {
    return 'can_read_sensitive'
  }
  return 'can_read_nonsensitive'
}
