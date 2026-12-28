/**
 * Canonical household topology schema and strict validation (Issue #30,
 * ADR-0008 §5, ADR-0012 §7).
 *
 * Models provider-neutral household homes, areas, devices, entities,
 * capability classes, explicit sensitivity classifications, and explicit
 * human-readable aliases while isolating device-substrate identifiers strictly
 * in mapping metadata.
 *
 * Security invariants enforced at parse time:
 * - Zero credentials, tokens, secrets, or credential-bearing URLs anywhere.
 * - Zero live device state or telemetry fields anywhere.
 * - Prototype-pollution defense (`__proto__`, `constructor`, `prototype`).
 * - Mandatory sensitivity floors for sensitive capability classes (never
 *   silently downgraded to `non-sensitive` and never inferred by a model).
 * - Strict referential integrity and uniqueness across canonical and substrate
 *   identifiers.
 */
import {
  HouseholdResourceRef,
  PlatformResourceId,
  ResourceSensitivity,
  type HouseholdResourceRefT,
  type PlatformResourceIdT,
  type ProblemDetailsT,
  type ProblemFieldErrorT,
  type ResourceSensitivityT,
} from '@secure-home/contracts'
import { createValidationProblem, type ProblemCorrelation } from '@secure-home/errors'
import { z } from 'zod'

export const TOPOLOGY_SCHEMA_VERSION = '1.0.0' as const

export const CAPABILITY_CLASSES = [
  'capability:garage_door',
  'capability:lock',
  'capability:alarm',
  'capability:camera',
  'capability:presence',
  'capability:access_history',
  'capability:climate',
  'capability:lighting',
  'capability:sensor',
  'capability:energy_telemetry',
] as const

export const CapabilityClassSchema = z.enum(CAPABILITY_CLASSES)
export type CapabilityClass = z.infer<typeof CapabilityClassSchema>

export const ENTITY_ROLES = ['primary', 'secondary', 'sensor'] as const
export const EntityRoleSchema = z.enum(ENTITY_ROLES)
export type EntityRole = z.infer<typeof EntityRoleSchema>

export const SENSITIVITY_RANK: Readonly<Record<ResourceSensitivityT, number>> = Object.freeze({
  'non-sensitive': 0,
  'household-sensitive': 1,
  'high-risk': 2,
})

/**
 * Mandatory minimum sensitivity floor per capability class (Issue #30 AC #3).
 *
 * Sensitive capability classes (`camera`, `presence`, `access_history`, `lock`,
 * `alarm`, `garage_door`) MUST be declared explicitly as at least
 * `household-sensitive` (with `high-risk` supported for any resource and
 * recommended for security-critical classes). They can NEVER be downgraded to
 * `non-sensitive`.
 */
export const CAPABILITY_MINIMUM_SENSITIVITY: Readonly<
  Record<CapabilityClass, ResourceSensitivityT>
> = Object.freeze({
  'capability:garage_door': 'household-sensitive',
  'capability:lock': 'household-sensitive',
  'capability:alarm': 'household-sensitive',
  'capability:camera': 'household-sensitive',
  'capability:presence': 'household-sensitive',
  'capability:access_history': 'household-sensitive',
  'capability:climate': 'non-sensitive',
  'capability:lighting': 'non-sensitive',
  'capability:sensor': 'non-sensitive',
  'capability:energy_telemetry': 'non-sensitive',
})

export const SENSITIVE_SUBSTRATE_DOMAINS = [
  'cover',
  'lock',
  'alarm_control_panel',
  'camera',
  'person',
  'device_tracker',
] as const

export type SensitiveSubstrateDomain = (typeof SENSITIVE_SUBSTRATE_DOMAINS)[number]

export const SENSITIVE_SUBSTRATE_DOMAIN_SET: ReadonlySet<string> = new Set(
  SENSITIVE_SUBSTRATE_DOMAINS,
)

export function extractSubstrateDomain(entityId: string): string {
  const dot = entityId.indexOf('.')
  return dot === -1 ? '' : entityId.slice(0, dot)
}

export const SENSITIVE_CAPABILITY_CLASSES: readonly CapabilityClass[] = Object.freeze(
  CAPABILITY_CLASSES.filter((cls) => CAPABILITY_MINIMUM_SENSITIVITY[cls] !== 'non-sensitive'),
)

/**
 * Normalizes a human-readable reference or alias for exact deterministic
 * lookup: trims outer whitespace, collapses internal ASCII whitespace to one
 * space, and lowercases. Never performs fuzzy, phonetic, or edit-distance
 * matching.
 */
export function normalizeTopologyLookupKey(raw: string): string {
  return raw
    .trim()
    .replace(/[ \t\r\n]+/g, ' ')
    .toLowerCase()
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

const HumanLabelSchema = z
  .string()
  .trim()
  .min(1, 'label must be non-empty')
  .max(128, 'label must be at most 128 characters')
  .refine((value) => !CONTROL_CHAR_RE.test(value), 'label must not contain control characters')

const SubstrateIdentifierSchema = z
  .string()
  .trim()
  .min(1, 'substrate identifier must be non-empty')
  .max(128, 'substrate identifier must be at most 128 characters')
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/,
    'substrate identifier must use printable identifier characters without whitespace',
  )

/**
 * Home Assistant style `<domain>.<object_id>` entity identifier, isolated
 * strictly inside entity mapping metadata and never promoted to canonical
 * platform identity.
 */
export const SubstrateEntityIdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/,
    'substrate_entity_id must match <domain>.<object_id> (lowercase alphanumeric and underscore)',
  )
  .max(128, 'substrate_entity_id must be at most 128 characters')

const RAW_SUBSTRATE_ENTITY_ID_RE = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/

export const TopologyHomeSchema = z.strictObject({
  id: PlatformResourceId,
  name: HumanLabelSchema,
  aliases: z.array(HumanLabelSchema).default([]),
  sensitivity: ResourceSensitivity.optional(),
})

export const TopologyAreaSchema = z.strictObject({
  id: PlatformResourceId,
  home_id: PlatformResourceId,
  name: HumanLabelSchema,
  aliases: z.array(HumanLabelSchema).default([]),
  sensitivity: ResourceSensitivity.optional(),
  substrate_area_id: SubstrateIdentifierSchema.optional(),
})

export const TopologyDeviceSchema = z.strictObject({
  id: PlatformResourceId,
  home_id: PlatformResourceId,
  area_id: PlatformResourceId,
  name: HumanLabelSchema,
  aliases: z.array(HumanLabelSchema).default([]),
  capability_class: CapabilityClassSchema,
  sensitivity: ResourceSensitivity,
  primary_entity_id: PlatformResourceId.optional(),
  entity_ids: z.array(PlatformResourceId).min(1).optional(),
  substrate_device_id: SubstrateIdentifierSchema.optional(),
})

export const TopologyEntitySchema = z.strictObject({
  id: PlatformResourceId,
  home_id: PlatformResourceId,
  area_id: PlatformResourceId,
  device_id: PlatformResourceId,
  name: HumanLabelSchema,
  aliases: z.array(HumanLabelSchema).default([]),
  capability_class: CapabilityClassSchema,
  sensitivity: ResourceSensitivity,
  substrate_entity_id: SubstrateEntityIdSchema,
  role: EntityRoleSchema,
  priority: z.number().int().min(0).max(10_000),
})

export const HouseholdTopologySchema = z.strictObject({
  schema_version: z.literal(TOPOLOGY_SCHEMA_VERSION),
  homes: z.array(TopologyHomeSchema).min(1, 'topology must declare at least one home'),
  areas: z.array(TopologyAreaSchema),
  devices: z.array(TopologyDeviceSchema),
  entities: z.array(TopologyEntitySchema),
})

export type TopologyHomeInput = z.input<typeof TopologyHomeSchema>
export type TopologyAreaInput = z.input<typeof TopologyAreaSchema>
export type TopologyDeviceInput = z.input<typeof TopologyDeviceSchema>
export type TopologyEntityInput = z.input<typeof TopologyEntitySchema>
export type HouseholdTopologyInput = z.input<typeof HouseholdTopologySchema>

export type TopologyHome = Readonly<z.output<typeof TopologyHomeSchema>>
export type TopologyArea = Readonly<z.output<typeof TopologyAreaSchema>>
export type TopologyDevice = Readonly<z.output<typeof TopologyDeviceSchema>>
export type TopologyEntity = Readonly<z.output<typeof TopologyEntitySchema>>
export type HouseholdTopology = Readonly<{
  readonly schema_version: typeof TOPOLOGY_SCHEMA_VERSION
  readonly homes: readonly TopologyHome[]
  readonly areas: readonly TopologyArea[]
  readonly devices: readonly TopologyDevice[]
  readonly entities: readonly TopologyEntity[]
}>

export type TopologyResourceRecord = TopologyHome | TopologyArea | TopologyDevice | TopologyEntity

export type TopologyValidationErrorCode =
  | 'invalid_json'
  | 'forbidden_prototype_key'
  | 'forbidden_credential_field'
  | 'forbidden_credential_value'
  | 'forbidden_live_state_field'
  | 'schema_violation'
  | 'substrate_id_as_canonical_id'
  | 'raw_substrate_id_forbidden'
  | 'duplicate_canonical_id'
  | 'duplicate_alias'
  | 'duplicate_substrate_area_id'
  | 'duplicate_substrate_device_id'
  | 'duplicate_substrate_entity_id'
  | 'unknown_home_reference'
  | 'unknown_area_reference'
  | 'unknown_device_reference'
  | 'inconsistent_home_hierarchy'
  | 'inconsistent_device_hierarchy'
  | 'invalid_primary_entity'
  | 'invalid_device_entity_list'
  | 'device_missing_entities'
  | 'device_missing_capability_entity'
  | 'sensitivity_floor_violation'
  | 'entity_sensitivity_below_device'
  | 'device_sensitivity_below_entity'

export interface TopologyValidationIssue {
  readonly path: string
  readonly code: TopologyValidationErrorCode
  readonly message: string
}

export class TopologyValidationError extends Error {
  public readonly issues: readonly TopologyValidationIssue[]

  public constructor(issues: readonly TopologyValidationIssue[], options?: { cause?: unknown }) {
    const summary = issues
      .map((issue) => `${issue.path} [${issue.code}]: ${issue.message}`)
      .join('; ')
    super(`Invalid household topology configuration: ${summary}`, options)
    this.name = 'TopologyValidationError'
    this.issues = Object.freeze([...issues])
  }

  public toProblemDetails(correlation?: ProblemCorrelation): ProblemDetailsT {
    const fieldErrors: ProblemFieldErrorT[] = this.issues.map((issue) => ({
      path: issue.path,
      code: issue.code,
      message: issue.message,
    }))
    return createValidationProblem(
      'Household topology configuration failed validation.',
      fieldErrors,
      correlation,
    )
  }
}

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const FORBIDDEN_CREDENTIAL_TOKENS: ReadonlySet<string> = new Set([
  'token',
  'tokens',
  'password',
  'passwd',
  'pwd',
  'secret',
  'secrets',
  'apikey',
  'credential',
  'credentials',
  'authorization',
  'cookie',
  'cookies',
  'privatekey',
  'accesskey',
  'bearer',
  'passphrase',
  'jwt',
  'oauth',
  'clientsecret',
  'refreshtoken',
  'accesstoken',
  'sessiontoken',
  'webhooksecret',
  'authheader',
  'hatoken',
  'longlivedtoken',
])

const FORBIDDEN_LIVE_STATE_KEYS: ReadonlySet<string> = new Set([
  'state',
  'states',
  'current_state',
  'live_state',
  'entity_state',
  'device_state',
  'last_changed',
  'last_updated',
  'last_reported',
  'observed_at',
  'received_at',
  'evaluated_at',
  'freshness',
  'position',
  'current_position',
  'battery_level',
  'battery',
  'temperature',
  'humidity',
  'is_open',
  'is_closed',
  'is_locked',
  'is_armed',
  'online',
  'available',
  'availability',
  'attributes',
  'live_attributes',
  'reading',
  'readings',
  'telemetry',
  'snapshot',
])

// Credential-value pattern detectors assembled from non-matching fragments so
// this validator never embeds a secret-shaped literal. Linear-time O(n) regexes
// prevent polynomial backtracking on hostile input.
const CREDENTIAL_URL_USERINFO_RE = /(?:^|[\s"'([<,:=])[a-z][a-z0-9+.-]*:\/\/[^/\s@]+@/i
const CREDENTIAL_URL_QUERY_RE =
  /[?&](?:token|access_token|api_key|apikey|password|secret|auth|bearer)=/i
const BEARER_VALUE_RE = /^\s*bearer\s+\S+/i
const KNOWN_SECRET_PREFIX_RE = new RegExp(
  [
    '\\b' + 'gh' + '[pousr]_[A-Za-z0-9]{16,}',
    '\\b' + 'sk' + '-[A-Za-z0-9]{16,}',
    '\\b' + 'AK' + 'IA[0-9A-Z]{16}',
    '-----BEGIN' + ' [A-Z ]*PRIVATE KEY-----',
    '\\b' + 'ey' + 'J[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{10,}',
  ].join('|'),
)

function splitKeyToSnakeCase(key: string): string {
  const raw = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase()
  let start = 0
  let end = raw.length
  while (start < end && raw.charCodeAt(start) === 95) start += 1
  while (end > start && raw.charCodeAt(end - 1) === 95) end -= 1
  return raw.slice(start, end)
}

function isCredentialFieldName(key: string): boolean {
  const snake = splitKeyToSnakeCase(key)
  const compact = snake.replace(/_/g, '')
  if (FORBIDDEN_CREDENTIAL_TOKENS.has(compact)) {
    return true
  }
  const tokens = snake.split('_').filter((part) => part.length > 0)
  for (const token of tokens) {
    if (FORBIDDEN_CREDENTIAL_TOKENS.has(token)) {
      return true
    }
  }
  return false
}

function isLiveStateFieldName(key: string): boolean {
  const normalized = splitKeyToSnakeCase(key)
  return FORBIDDEN_LIVE_STATE_KEYS.has(normalized)
}

function containsForbiddenCredentialValue(value: string): boolean {
  return (
    CREDENTIAL_URL_USERINFO_RE.test(value) ||
    CREDENTIAL_URL_QUERY_RE.test(value) ||
    BEARER_VALUE_RE.test(value) ||
    KNOWN_SECRET_PREFIX_RE.test(value)
  )
}

export interface RawObjectHygieneOptions {
  readonly checkCredentialsAndLiveState: boolean
}

/**
 * Cycle-safe, DAG-friendly raw input inspector shared by topology and snapshot
 * parsers. Rejects genuine circular references, custom prototypes, and
 * prototype-pollution property names (`__proto__`, `constructor`, `prototype`),
 * and optionally enforces zero-credential and zero-live-state hygiene.
 */
export function inspectRawObjectHygiene(
  value: unknown,
  rootPath: string,
  options: RawObjectHygieneOptions,
): TopologyValidationIssue[] {
  const issues: TopologyValidationIssue[] = []
  const ancestors = new WeakSet<object>()
  const verified = new WeakSet<object>()

  const walk = (node: unknown, path: string): void => {
    if (typeof node === 'string') {
      if (options.checkCredentialsAndLiveState && containsForbiddenCredentialValue(node)) {
        issues.push({
          path,
          code: 'forbidden_credential_value',
          message:
            'topology configuration must not contain credentials, tokens, or credential-bearing URLs',
        })
      }
      return
    }

    if (node === null || typeof node !== 'object') {
      return
    }

    if (ancestors.has(node)) {
      issues.push({
        path,
        code: 'schema_violation',
        message: 'circular object reference is not permitted',
      })
      return
    }

    if (verified.has(node)) {
      return
    }

    ancestors.add(node)
    const issuesBefore = issues.length
    try {
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) {
          walk(node[i], `${path}[${String(i)}]`)
        }
        return
      }

      const proto: unknown = Object.getPrototypeOf(node)
      if (proto !== Object.prototype && proto !== null) {
        issues.push({
          path,
          code: 'forbidden_prototype_key',
          message: 'input must contain plain objects without custom prototypes',
        })
        return
      }

      const record = node as Record<string, unknown>
      const ownKeys = Object.getOwnPropertyNames(record)

      for (const key of ownKeys) {
        const childPath = path === rootPath ? key : `${path}.${key}`
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          issues.push({
            path: childPath,
            code: 'forbidden_prototype_key',
            message: `forbidden prototype property "${key}" is not permitted`,
          })
          continue
        }

        if (options.checkCredentialsAndLiveState) {
          if (isCredentialFieldName(key)) {
            issues.push({
              path: childPath,
              code: 'forbidden_credential_field',
              message: `credential or secret field "${key}" is forbidden in household topology configuration`,
            })
            continue
          }

          if (isLiveStateFieldName(key)) {
            issues.push({
              path: childPath,
              code: 'forbidden_live_state_field',
              message: `live state or telemetry field "${key}" is forbidden in static household topology configuration`,
            })
            continue
          }
        }

        walk(record[key], childPath)
      }
    } finally {
      ancestors.delete(node)
      if (issues.length === issuesBefore) {
        verified.add(node)
      }
    }
  }

  walk(value, rootPath)
  return issues
}

function checkHumanLabelAndAliases(
  name: string,
  aliases: readonly string[],
  basePath: string,
  issues: TopologyValidationIssue[],
): void {
  if (RAW_SUBSTRATE_ENTITY_ID_RE.test(normalizeTopologyLookupKey(name))) {
    issues.push({
      path: `${basePath}.name`,
      code: 'raw_substrate_id_forbidden',
      message: `human-readable name "${name}" must not use a raw device-substrate entity id format`,
    })
  }
  const seen = new Set<string>()
  for (let i = 0; i < aliases.length; i += 1) {
    const alias = aliases[i]
    if (alias === undefined) continue
    const normalized = normalizeTopologyLookupKey(alias)
    if (RAW_SUBSTRATE_ENTITY_ID_RE.test(normalized)) {
      issues.push({
        path: `${basePath}.aliases[${String(i)}]`,
        code: 'raw_substrate_id_forbidden',
        message: `alias "${alias}" must not use a raw device-substrate entity id format`,
      })
      continue
    }
    if (seen.has(normalized)) {
      issues.push({
        path: `${basePath}.aliases[${String(i)}]`,
        code: 'duplicate_alias',
        message: `duplicate normalized alias "${normalized}" on the same resource`,
      })
      continue
    }
    seen.add(normalized)
  }
}

function checkCanonicalIdHygiene(
  id: PlatformResourceIdT,
  path: string,
  seenCanonicalIds: Map<PlatformResourceIdT, string>,
  issues: TopologyValidationIssue[],
): void {
  if (RAW_SUBSTRATE_ENTITY_ID_RE.test(id)) {
    issues.push({
      path,
      code: 'substrate_id_as_canonical_id',
      message: `canonical platform id "${id}" must not use a raw device-substrate entity id format`,
    })
  }
  const previousPath = seenCanonicalIds.get(id)
  if (previousPath !== undefined) {
    issues.push({
      path,
      code: 'duplicate_canonical_id',
      message: `duplicate canonical id "${id}" (already declared at ${previousPath})`,
    })
  } else {
    seenCanonicalIds.set(id, path)
  }
}

function validateTopologyInvariants(
  parsed: z.output<typeof HouseholdTopologySchema>,
): TopologyValidationIssue[] {
  const issues: TopologyValidationIssue[] = []

  const seenCanonicalIds = new Map<PlatformResourceIdT, string>()
  const homesById = new Map<PlatformResourceIdT, TopologyHome>()
  const areasById = new Map<PlatformResourceIdT, TopologyArea>()
  const devicesById = new Map<PlatformResourceIdT, TopologyDevice>()
  const entitiesById = new Map<PlatformResourceIdT, TopologyEntity>()
  const entitiesByDeviceId = new Map<PlatformResourceIdT, TopologyEntity[]>()

  const seenSubstrateAreas = new Map<string, string>()
  const seenSubstrateDevices = new Map<string, string>()
  const seenSubstrateEntities = new Map<string, string>()

  for (let i = 0; i < parsed.homes.length; i += 1) {
    const home = parsed.homes[i]
    if (home === undefined) continue
    const basePath = `homes[${String(i)}]`
    checkCanonicalIdHygiene(home.id, `${basePath}.id`, seenCanonicalIds, issues)
    checkHumanLabelAndAliases(home.name, home.aliases, basePath, issues)
    homesById.set(home.id, home)
  }

  for (let i = 0; i < parsed.areas.length; i += 1) {
    const area = parsed.areas[i]
    if (area === undefined) continue
    const basePath = `areas[${String(i)}]`
    checkCanonicalIdHygiene(area.id, `${basePath}.id`, seenCanonicalIds, issues)
    checkHumanLabelAndAliases(area.name, area.aliases, basePath, issues)

    if (!homesById.has(area.home_id)) {
      issues.push({
        path: `${basePath}.home_id`,
        code: 'unknown_home_reference',
        message: `area "${area.id}" references unknown home "${area.home_id}"`,
      })
    }

    if (area.substrate_area_id !== undefined) {
      const prior = seenSubstrateAreas.get(area.substrate_area_id)
      if (prior !== undefined) {
        issues.push({
          path: `${basePath}.substrate_area_id`,
          code: 'duplicate_substrate_area_id',
          message: `duplicate substrate_area_id "${area.substrate_area_id}" (already bound at ${prior})`,
        })
      } else {
        seenSubstrateAreas.set(area.substrate_area_id, `${basePath}.substrate_area_id`)
      }
    }

    areasById.set(area.id, area)
  }

  for (let i = 0; i < parsed.devices.length; i += 1) {
    const device = parsed.devices[i]
    if (device === undefined) continue
    const basePath = `devices[${String(i)}]`
    checkCanonicalIdHygiene(device.id, `${basePath}.id`, seenCanonicalIds, issues)
    checkHumanLabelAndAliases(device.name, device.aliases, basePath, issues)

    if (!homesById.has(device.home_id)) {
      issues.push({
        path: `${basePath}.home_id`,
        code: 'unknown_home_reference',
        message: `device "${device.id}" references unknown home "${device.home_id}"`,
      })
    }

    const area = areasById.get(device.area_id)
    if (area === undefined) {
      issues.push({
        path: `${basePath}.area_id`,
        code: 'unknown_area_reference',
        message: `device "${device.id}" references unknown area "${device.area_id}"`,
      })
    } else if (area.home_id !== device.home_id) {
      issues.push({
        path: `${basePath}.home_id`,
        code: 'inconsistent_home_hierarchy',
        message: `device "${device.id}" declares home_id "${device.home_id}" but area "${area.id}" belongs to "${area.home_id}"`,
      })
    }

    const minSensitivity = CAPABILITY_MINIMUM_SENSITIVITY[device.capability_class]
    if (SENSITIVITY_RANK[device.sensitivity] < SENSITIVITY_RANK[minSensitivity]) {
      issues.push({
        path: `${basePath}.sensitivity`,
        code: 'sensitivity_floor_violation',
        message: `device "${device.id}" with capability_class "${device.capability_class}" requires sensitivity at least "${minSensitivity}", got "${device.sensitivity}"`,
      })
    }

    if (device.substrate_device_id !== undefined) {
      const prior = seenSubstrateDevices.get(device.substrate_device_id)
      if (prior !== undefined) {
        issues.push({
          path: `${basePath}.substrate_device_id`,
          code: 'duplicate_substrate_device_id',
          message: `duplicate substrate_device_id "${device.substrate_device_id}" (already bound at ${prior})`,
        })
      } else {
        seenSubstrateDevices.set(device.substrate_device_id, `${basePath}.substrate_device_id`)
      }
    }

    devicesById.set(device.id, device)
  }

  for (let i = 0; i < parsed.entities.length; i += 1) {
    const entity = parsed.entities[i]
    if (entity === undefined) continue
    const basePath = `entities[${String(i)}]`
    checkCanonicalIdHygiene(entity.id, `${basePath}.id`, seenCanonicalIds, issues)
    checkHumanLabelAndAliases(entity.name, entity.aliases, basePath, issues)

    if (entity.id === entity.substrate_entity_id) {
      issues.push({
        path: `${basePath}.id`,
        code: 'substrate_id_as_canonical_id',
        message: `entity canonical id "${entity.id}" must remain distinct from substrate_entity_id`,
      })
    }

    const priorSubstrate = seenSubstrateEntities.get(entity.substrate_entity_id)
    if (priorSubstrate !== undefined) {
      issues.push({
        path: `${basePath}.substrate_entity_id`,
        code: 'duplicate_substrate_entity_id',
        message: `duplicate substrate_entity_id "${entity.substrate_entity_id}" (already bound at ${priorSubstrate})`,
      })
    } else {
      seenSubstrateEntities.set(entity.substrate_entity_id, `${basePath}.substrate_entity_id`)
    }

    if (!homesById.has(entity.home_id)) {
      issues.push({
        path: `${basePath}.home_id`,
        code: 'unknown_home_reference',
        message: `entity "${entity.id}" references unknown home "${entity.home_id}"`,
      })
    }

    if (!areasById.has(entity.area_id)) {
      issues.push({
        path: `${basePath}.area_id`,
        code: 'unknown_area_reference',
        message: `entity "${entity.id}" references unknown area "${entity.area_id}"`,
      })
    }

    const device = devicesById.get(entity.device_id)
    if (device === undefined) {
      issues.push({
        path: `${basePath}.device_id`,
        code: 'unknown_device_reference',
        message: `entity "${entity.id}" references unknown device "${entity.device_id}"`,
      })
    } else {
      if (entity.home_id !== device.home_id || entity.area_id !== device.area_id) {
        issues.push({
          path: `${basePath}.device_id`,
          code: 'inconsistent_device_hierarchy',
          message: `entity "${entity.id}" hierarchy (${entity.home_id}/${entity.area_id}) does not match device "${device.id}" (${device.home_id}/${device.area_id})`,
        })
      }

      if (SENSITIVITY_RANK[entity.sensitivity] < SENSITIVITY_RANK[device.sensitivity]) {
        issues.push({
          path: `${basePath}.sensitivity`,
          code: 'entity_sensitivity_below_device',
          message: `entity "${entity.id}" sensitivity "${entity.sensitivity}" must not be lower than parent device "${device.id}" sensitivity "${device.sensitivity}"`,
        })
      }
    }

    const minByCapability = CAPABILITY_MINIMUM_SENSITIVITY[entity.capability_class]
    const substrateDomain = extractSubstrateDomain(entity.substrate_entity_id)
    const minBySubstrate: ResourceSensitivityT = SENSITIVE_SUBSTRATE_DOMAIN_SET.has(substrateDomain)
      ? 'household-sensitive'
      : 'non-sensitive'
    const requiredMinSensitivity =
      SENSITIVITY_RANK[minByCapability] >= SENSITIVITY_RANK[minBySubstrate]
        ? minByCapability
        : minBySubstrate
    if (SENSITIVITY_RANK[entity.sensitivity] < SENSITIVITY_RANK[requiredMinSensitivity]) {
      const reason =
        SENSITIVITY_RANK[minByCapability] >= SENSITIVITY_RANK[minBySubstrate]
          ? `capability_class "${entity.capability_class}"`
          : `sensitive substrate domain "${substrateDomain}"`
      issues.push({
        path: `${basePath}.sensitivity`,
        code: 'sensitivity_floor_violation',
        message: `entity "${entity.id}" with ${reason} requires sensitivity at least "${requiredMinSensitivity}", got "${entity.sensitivity}"`,
      })
    }

    entitiesById.set(entity.id, entity)
    const deviceEntities = entitiesByDeviceId.get(entity.device_id)
    if (deviceEntities === undefined) {
      entitiesByDeviceId.set(entity.device_id, [entity])
    } else {
      deviceEntities.push(entity)
    }
  }

  for (let i = 0; i < parsed.devices.length; i += 1) {
    const device = parsed.devices[i]
    if (device === undefined) continue
    const basePath = `devices[${String(i)}]`
    const boundEntities = entitiesByDeviceId.get(device.id) ?? []

    if (boundEntities.length === 0) {
      issues.push({
        path: basePath,
        code: 'device_missing_entities',
        message: `device "${device.id}" must have at least one mapped entity`,
      })
    } else {
      const hasMatchingCapabilityEntity = boundEntities.some(
        (bound) => bound.capability_class === device.capability_class,
      )
      if (!hasMatchingCapabilityEntity) {
        issues.push({
          path: basePath,
          code: 'device_missing_capability_entity',
          message: `device "${device.id}" must have at least one bound entity matching device capability_class "${device.capability_class}"`,
        })
      }
      let maxEntitySensitivity = boundEntities[0]?.sensitivity ?? 'non-sensitive'
      let maxEntityId = boundEntities[0]?.id ?? ''
      for (const bound of boundEntities) {
        if (SENSITIVITY_RANK[bound.sensitivity] > SENSITIVITY_RANK[maxEntitySensitivity]) {
          maxEntitySensitivity = bound.sensitivity
          maxEntityId = bound.id
        }
      }
      if (SENSITIVITY_RANK[device.sensitivity] < SENSITIVITY_RANK[maxEntitySensitivity]) {
        issues.push({
          path: `${basePath}.sensitivity`,
          code: 'device_sensitivity_below_entity',
          message: `device "${device.id}" sensitivity "${device.sensitivity}" must be at least as high as bound entity "${maxEntityId}" sensitivity "${maxEntitySensitivity}"`,
        })
      }
    }

    if (device.primary_entity_id !== undefined) {
      const primary = entitiesById.get(device.primary_entity_id)
      if (primary === undefined || primary.device_id !== device.id) {
        issues.push({
          path: `${basePath}.primary_entity_id`,
          code: 'invalid_primary_entity',
          message: `device "${device.id}" primary_entity_id "${device.primary_entity_id}" must reference an entity belonging to that device`,
        })
      } else if (primary.role !== 'primary') {
        issues.push({
          path: `${basePath}.primary_entity_id`,
          code: 'invalid_primary_entity',
          message: `device "${device.id}" primary_entity_id "${device.primary_entity_id}" must reference an entity with role "primary", got "${primary.role}"`,
        })
      } else if (primary.capability_class !== device.capability_class) {
        issues.push({
          path: `${basePath}.primary_entity_id`,
          code: 'invalid_primary_entity',
          message: `device "${device.id}" primary_entity_id "${device.primary_entity_id}" capability_class "${primary.capability_class}" must match device capability_class "${device.capability_class}"`,
        })
      }
    }

    if (device.entity_ids !== undefined) {
      const listed = new Set<PlatformResourceIdT>()
      for (let j = 0; j < device.entity_ids.length; j += 1) {
        const refId = device.entity_ids[j]
        if (refId === undefined) continue
        if (listed.has(refId)) {
          issues.push({
            path: `${basePath}.entity_ids[${String(j)}]`,
            code: 'invalid_device_entity_list',
            message: `device "${device.id}" repeats entity id "${refId}" in entity_ids`,
          })
          continue
        }
        listed.add(refId)
        const target = entitiesById.get(refId)
        if (target === undefined || target.device_id !== device.id) {
          issues.push({
            path: `${basePath}.entity_ids[${String(j)}]`,
            code: 'invalid_device_entity_list',
            message: `device "${device.id}" entity_ids entry "${refId}" does not belong to this device`,
          })
        }
      }

      if (device.primary_entity_id !== undefined && !listed.has(device.primary_entity_id)) {
        issues.push({
          path: `${basePath}.entity_ids`,
          code: 'invalid_device_entity_list',
          message: `device "${device.id}" entity_ids must include primary_entity_id "${device.primary_entity_id}"`,
        })
      }

      for (const bound of boundEntities) {
        if (!listed.has(bound.id)) {
          issues.push({
            path: `${basePath}.entity_ids`,
            code: 'invalid_device_entity_list',
            message: `device "${device.id}" declares entity_ids but omits bound entity "${bound.id}"`,
          })
        }
      }
    }
  }

  return issues
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item)
    }
    return Object.freeze(value)
  }
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    deepFreeze(record[key])
  }
  return Object.freeze(value)
}

/**
 * Validates and freezes a household topology configuration from an untrusted
 * plain object. Rejects credentials, live-state fields, prototype keys,
 * sensitivity-floor violations, and referential integrity defects with a
 * deterministic `TopologyValidationError`.
 */
export function parseHouseholdTopology(raw: unknown): HouseholdTopology {
  const securityIssues = inspectRawObjectHygiene(raw, 'topology', {
    checkCredentialsAndLiveState: true,
  })

  if (securityIssues.length > 0) {
    throw new TopologyValidationError(securityIssues)
  }

  const parsed = HouseholdTopologySchema.safeParse(raw)
  if (!parsed.success) {
    const schemaIssues: TopologyValidationIssue[] = parsed.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join('.') : 'topology',
      code: 'schema_violation',
      message: issue.message,
    }))
    throw new TopologyValidationError(schemaIssues)
  }

  const invariantIssues = validateTopologyInvariants(parsed.data)
  if (invariantIssues.length > 0) {
    throw new TopologyValidationError(invariantIssues)
  }

  const frozen: HouseholdTopology = {
    schema_version: parsed.data.schema_version,
    homes: parsed.data.homes.map((home) => ({ ...home, aliases: [...home.aliases] })),
    areas: parsed.data.areas.map((area) => ({ ...area, aliases: [...area.aliases] })),
    devices: parsed.data.devices.map((device) => ({
      ...device,
      aliases: [...device.aliases],
      ...(device.entity_ids !== undefined ? { entity_ids: [...device.entity_ids] } : {}),
    })),
    entities: parsed.data.entities.map((entity) => ({ ...entity, aliases: [...entity.aliases] })),
  }

  return deepFreeze(frozen)
}

/**
 * Parses and validates a JSON-encoded household topology configuration.
 */
export function parseHouseholdTopologyJson(jsonText: string): HouseholdTopology {
  let decoded: unknown
  try {
    decoded = JSON.parse(jsonText)
  } catch (error: unknown) {
    throw new TopologyValidationError(
      [
        {
          path: 'topology',
          code: 'invalid_json',
          message: 'topology configuration is not valid JSON',
        },
      ],
      { cause: error },
    )
  }
  return parseHouseholdTopology(decoded)
}

/**
 * Projects any canonical topology record (`home`, `area`, `device`, `entity`)
 * into `@secure-home/contracts`'s provider-neutral `HouseholdResourceRef`.
 *
 * Substrate identifiers (`substrate_entity_id`, `substrate_device_id`,
 * `substrate_area_id`) are never leaked into `HouseholdResourceRef`.
 */
export function toHouseholdResourceRef(item: TopologyResourceRecord): HouseholdResourceRefT {
  if ('device_id' in item) {
    return HouseholdResourceRef.parse({
      kind: 'entity',
      id: item.id,
      sensitivity: item.sensitivity,
      home_id: item.home_id,
      area_id: item.area_id,
      capability_class: item.capability_class,
    })
  }
  if ('area_id' in item) {
    return HouseholdResourceRef.parse({
      kind: 'device',
      id: item.id,
      sensitivity: item.sensitivity,
      home_id: item.home_id,
      area_id: item.area_id,
      capability_class: item.capability_class,
    })
  }
  if ('home_id' in item) {
    return HouseholdResourceRef.parse({
      kind: 'area',
      id: item.id,
      sensitivity: item.sensitivity ?? 'household-sensitive',
      home_id: item.home_id,
    })
  }
  return HouseholdResourceRef.parse({
    kind: 'home',
    id: item.id,
    sensitivity: item.sensitivity ?? 'household-sensitive',
  })
}
