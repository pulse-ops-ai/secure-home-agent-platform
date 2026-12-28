/**
 * Versioned read-only execution profile loading, canonical SHA-256 digest
 * computation, strict profile-capability grant enforcement, and trusted
 * synthetic run-context verification for `@secure-home/agent-home-status`
 * (GitHub Issue #37, ADR-0003, ADR-0004, ADR-0006, ADR-0007, ADR-0010).
 *
 * Offline conformance note: `HOME_STATUS_OFFLINE_PLACEHOLDER_IMAGE_DIGEST` is
 * an offline conformance placeholder digest, NOT a live sandbox container
 * image. Live sandboxed execution remains gated on L9/#57, U2/#7, and U4/#9.
 */
import { createHash } from 'node:crypto'
import {
  GARAGE_DOOR_STATE_TOOL_DECLARATION,
  SOLAR_GENERATION_STATE_TOOL_DECLARATION,
} from '@secure-home/agent-sdk'
import {
  CorrelationId,
  Digest,
  ExecutionProfile,
  PrincipalSub,
  type CorrelationIdT,
  type DigestT,
  type ExecutionProfileT,
  type PrincipalSubT,
} from '@secure-home/contracts'
import {
  type HomeStatusApprovedCapability,
  type HomeStatusApprovedTool,
  type HomeStatusProfileGrantValidationResult,
  type HomeStatusRunEvidence,
  type HomeStatusSupportedProfileVersion,
} from './types.js'

export const HOME_STATUS_PROFILE_NAME = 'household-home-status' as const
export const HOME_STATUS_PROFILE_VERSION = '1.0.0' as const
export const HOME_STATUS_PROFILE_V1_1_VERSION = '1.1.0' as const
export const HOME_STATUS_SUPPORTED_PROFILE_VERSIONS: readonly HomeStatusSupportedProfileVersion[] =
  Object.freeze(['1.0.0', '1.1.0'] as const)
export const HOME_STATUS_PRINCIPAL_SUB = 'agent:home-status' as const
export const HOME_STATUS_REQUIRED_TOOL = 'garage.getDoorState' as const
export const HOME_STATUS_REQUIRED_CAPABILITY = 'household.garage.read' as const
export const HOME_STATUS_SOLAR_TOOL = 'energy.getSolarGeneration' as const
export const HOME_STATUS_SOLAR_CAPABILITY = 'household.energy.solar.read' as const
export const HOME_STATUS_OFFLINE_ADAPTER_ID = 'offline-deterministic-home-status' as const

if (
  GARAGE_DOOR_STATE_TOOL_DECLARATION.operationId !== HOME_STATUS_REQUIRED_TOOL ||
  GARAGE_DOOR_STATE_TOOL_DECLARATION.capability !== HOME_STATUS_REQUIRED_CAPABILITY ||
  SOLAR_GENERATION_STATE_TOOL_DECLARATION.operationId !== HOME_STATUS_SOLAR_TOOL ||
  SOLAR_GENERATION_STATE_TOOL_DECLARATION.capability !== HOME_STATUS_SOLAR_CAPABILITY
) {
  throw new Error('Home-status required tool declaration diverged from @secure-home/agent-sdk.')
}

/**
 * Offline conformance placeholder image digest pinned in
 * `profiles/household/home-status/v1.0.0.json`. NOT a live sandbox container
 * image — live sandbox execution remains gated on L9/#57, U2/#7, and U4/#9.
 */
export const HOME_STATUS_OFFLINE_PLACEHOLDER_IMAGE_DIGEST =
  'sha256:0000000000000000000000000000000000000000000000000000000000000037' as const

/**
 * Distinct offline conformance placeholder image digest pinned in
 * `profiles/household/home-status/v1.1.0.json`.
 */
export const HOME_STATUS_V1_1_OFFLINE_PLACEHOLDER_IMAGE_DIGEST =
  'sha256:0000000000000000000000000000000000000000000000000000000000000110' as const

/**
 * Canonical bytes of `profiles/household/home-status/v1.0.0.json`.
 * Tested for exact byte-for-byte parity with the committed profile file.
 */
export const HOME_STATUS_EXECUTION_PROFILE_RAW_JSON = `{
  "contract_id": "execution-profile",
  "contract_version": "1.0.0",
  "identity": {
    "name": "household-home-status",
    "version": "1.0.0"
  },
  "runtime": {
    "image_digest": "sha256:0000000000000000000000000000000000000000000000000000000000000037",
    "adapter": "offline-deterministic-home-status"
  },
  "capability": {
    "tools": ["garage.getDoorState"],
    "mounts": [],
    "network": {
      "default": "deny",
      "granted_destinations": []
    },
    "credentials": []
  },
  "execution": {
    "routing_class": "R0",
    "model_route": "none",
    "fallback": "refuse"
  },
  "limits": {
    "wall_clock_seconds": 15,
    "cpu_cores": 0.5,
    "memory_bytes": 67108864,
    "pids": 16,
    "output_bytes": 65536
  },
  "principal": {
    "sub": "agent:home-status",
    "actor_required": true
  },
  "knowledge": {
    "selection": "home-status-default"
  },
  "evidence": {
    "contract": "evidence-bundle@2.0.0"
  }
}
`

/**
 * Canonical bytes of `profiles/household/home-status/v1.1.0.json`.
 * Tested for exact byte-for-byte parity with the committed profile file.
 */
export const HOME_STATUS_EXECUTION_PROFILE_V1_1_RAW_JSON = `{
  "contract_id": "execution-profile",
  "contract_version": "1.0.0",
  "identity": {
    "name": "household-home-status",
    "version": "1.1.0"
  },
  "runtime": {
    "image_digest": "sha256:0000000000000000000000000000000000000000000000000000000000000110",
    "adapter": "offline-deterministic-home-status"
  },
  "capability": {
    "tools": ["garage.getDoorState", "energy.getSolarGeneration"],
    "mounts": [],
    "network": {
      "default": "deny",
      "granted_destinations": []
    },
    "credentials": []
  },
  "execution": {
    "routing_class": "R0",
    "model_route": "none",
    "fallback": "refuse"
  },
  "limits": {
    "wall_clock_seconds": 15,
    "cpu_cores": 0.5,
    "memory_bytes": 67108864,
    "pids": 16,
    "output_bytes": 65536
  },
  "principal": {
    "sub": "agent:home-status",
    "actor_required": true
  },
  "knowledge": {
    "selection": "home-status-default"
  },
  "evidence": {
    "contract": "evidence-bundle@2.0.0"
  }
}
`

const APPROVED_TOOLS_BY_VERSION: Readonly<
  Record<HomeStatusSupportedProfileVersion, readonly HomeStatusApprovedTool[]>
> = Object.freeze({
  '1.0.0': Object.freeze([HOME_STATUS_REQUIRED_TOOL] as const),
  '1.1.0': Object.freeze([HOME_STATUS_REQUIRED_TOOL, HOME_STATUS_SOLAR_TOOL] as const),
})

const CAPABILITY_BY_TOOL: Readonly<Record<HomeStatusApprovedTool, HomeStatusApprovedCapability>> =
  Object.freeze({
    'garage.getDoorState': HOME_STATUS_REQUIRED_CAPABILITY,
    'energy.getSolarGeneration': HOME_STATUS_SOLAR_CAPABILITY,
  })
const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
])
const HUMAN_ACTOR_SUB_RE = /^user:[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const ALLOWED_RUN_CONTEXT_KEYS: ReadonlySet<string> = new Set([
  'runId',
  'profile',
  'profileDigest',
  'delegatedActorSub',
  'correlationId',
  'requestId',
  'causationId',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

type ObjectSafetyStatus = 'ok' | 'forbidden_key' | 'circular'

function inspectObjectSafety(
  value: unknown,
  inStack: Set<object> = new Set<object>(),
  clean: Set<object> = new Set<object>(),
): ObjectSafetyStatus {
  if (typeof value !== 'object' || value === null) {
    return 'ok'
  }
  if (inStack.has(value)) {
    return 'circular'
  }
  if (clean.has(value)) {
    return 'ok'
  }
  inStack.add(value)
  try {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        return 'forbidden_key'
      }
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const res = inspectObjectSafety(item, inStack, clean)
        if (res !== 'ok') {
          return res
        }
      }
    } else {
      const record = value as Record<string, unknown>
      for (const key of Object.getOwnPropertyNames(record)) {
        const res = inspectObjectSafety(record[key], inStack, clean)
        if (res !== 'ok') {
          return res
        }
      }
    }
  } finally {
    inStack.delete(value)
  }
  clean.add(value)
  return 'ok'
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) {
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

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const entries = keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
  return `{${entries.join(',')}}`
}

const CACHED_HOME_STATUS_PROFILE: ExecutionProfileT = deepFreeze(
  ExecutionProfile.parse(JSON.parse(HOME_STATUS_EXECUTION_PROFILE_RAW_JSON) as unknown),
)

const CACHED_HOME_STATUS_PROFILE_V1_1: ExecutionProfileT = deepFreeze(
  ExecutionProfile.parse(JSON.parse(HOME_STATUS_EXECUTION_PROFILE_V1_1_RAW_JSON) as unknown),
)

/**
 * Loads and returns a fresh, schema-validated, deep-frozen copy of the
 * immutable read-only `household-home-status@1.0.0` execution profile
 * (`profiles/household/home-status/v1.0.0.json`).
 */
export function loadHomeStatusExecutionProfile(): ExecutionProfileT {
  const cloned: unknown = JSON.parse(HOME_STATUS_EXECUTION_PROFILE_RAW_JSON)
  return deepFreeze(ExecutionProfile.parse(cloned))
}

/**
 * Loads and returns a fresh, schema-validated, deep-frozen copy of the
 * versioned read-only `household-home-status@1.1.0` execution profile
 * (`profiles/household/home-status/v1.1.0.json`), granting strictly
 * `garage.getDoorState` and `energy.getSolarGeneration`.
 */
export function loadHomeStatusExecutionProfileV1_1(): ExecutionProfileT {
  const cloned: unknown = JSON.parse(HOME_STATUS_EXECUTION_PROFILE_V1_1_RAW_JSON)
  return deepFreeze(ExecutionProfile.parse(cloned))
}

/** Loads a supported versioned execution profile (`1.0.0` or `1.1.0`). */
export function loadHomeStatusExecutionProfileByVersion(
  version: HomeStatusSupportedProfileVersion,
): ExecutionProfileT {
  return version === '1.1.0'
    ? loadHomeStatusExecutionProfileV1_1()
    : loadHomeStatusExecutionProfile()
}

/**
 * Computes the deterministic SHA-256 content digest (`sha256:<64 hex>`) over
 * the canonical key-sorted JSON serialization of a schema-validated
 * `ExecutionProfile`.
 */
export function computeExecutionProfileDigest(profile: ExecutionProfileT): DigestT {
  const safety = inspectObjectSafety(profile)
  if (safety === 'circular') {
    throw new TypeError('ExecutionProfile must not contain circular references.')
  }
  if (safety === 'forbidden_key') {
    throw new TypeError('ExecutionProfile must not contain prototype keys.')
  }
  const validated = ExecutionProfile.parse(profile)
  const serialized = canonicalJson(validated)
  const hex = createHash('sha256').update(serialized, 'utf8').digest('hex')
  return Digest.parse(`sha256:${hex}`)
}

/**
 * Validates that an execution profile strictly satisfies every read-only `R0`
 * capability, principal, delegation, mount, network, and knowledge-isolation
 * requirement for `@secure-home/agent-home-status`.
 *
 * Fails closed on any schema error, version mismatch, missing
 * `garage.getDoorState` grant, unapproved/widened tool grant, non-`R0`
 * routing, implicit model fallback, wrong principal, `actor_required: false`,
 * any filesystem mount, any external network destination, or any credential
 * grant.
 */
export function validateHomeStatusProfileGrant(
  profile: unknown,
): HomeStatusProfileGrantValidationResult {
  if (!isPlainRecord(profile)) {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(['Execution profile must be a plain object.']),
    })
  }

  const safety = inspectObjectSafety(profile)
  if (safety === 'circular') {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(['Execution profile must not contain circular references.']),
    })
  }
  if (safety === 'forbidden_key') {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(['Execution profile must not contain prototype keys.']),
    })
  }

  const parsed = ExecutionProfile.safeParse(profile)
  if (!parsed.success) {
    const schemaReasons = parsed.error.issues.map((issue) => {
      const pathStr = issue.path.length > 0 ? issue.path.join('.') : '(root)'
      return `Schema validation failed at ${pathStr}: ${issue.message}`
    })
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(schemaReasons),
    })
  }

  const value = parsed.data
  const reasons: string[] = []

  if (value.identity.name !== HOME_STATUS_PROFILE_NAME) {
    reasons.push(
      `Profile identity.name must be "${HOME_STATUS_PROFILE_NAME}" (got "${value.identity.name}").`,
    )
  }

  const isSupportedVersion =
    value.identity.version === HOME_STATUS_PROFILE_VERSION ||
    value.identity.version === HOME_STATUS_PROFILE_V1_1_VERSION

  if (!isSupportedVersion) {
    reasons.push(
      `Profile identity.version must be one of ${HOME_STATUS_SUPPORTED_PROFILE_VERSIONS.join(', ')} (got "${value.identity.version}").`,
    )
  }

  if (value.execution.routing_class !== 'R0') {
    reasons.push(
      `Profile execution.routing_class must be "R0" for deterministic zero-egress execution (got "${value.execution.routing_class}").`,
    )
  }

  if (value.execution.model_route !== 'none') {
    reasons.push(
      `Profile execution.model_route must be "none" for zero-LLM execution (got "${value.execution.model_route}").`,
    )
  }

  if (value.execution.fallback !== 'refuse') {
    reasons.push(
      `Profile execution.fallback must be "refuse" to prevent implicit escalation (got "${value.execution.fallback}").`,
    )
  }

  if (value.principal.sub !== HOME_STATUS_PRINCIPAL_SUB) {
    reasons.push(
      `Profile principal.sub must be "${HOME_STATUS_PRINCIPAL_SUB}" (got "${value.principal.sub}").`,
    )
  }

  if (!value.principal.actor_required) {
    reasons.push(
      'Profile principal.actor_required must be true; autonomous execution is not permitted.',
    )
  }

  if (value.runtime.adapter === value.principal.sub) {
    reasons.push('Profile runtime.adapter must remain distinct from principal.sub.')
  }

  const expectedToolsForVersion: readonly HomeStatusApprovedTool[] = isSupportedVersion
    ? APPROVED_TOOLS_BY_VERSION[value.identity.version as HomeStatusSupportedProfileVersion]
    : APPROVED_TOOLS_BY_VERSION['1.0.0']
  const approvedToolSet = new Set<string>(expectedToolsForVersion)

  const uniqueTools = new Set(value.capability.tools)
  for (const requiredTool of expectedToolsForVersion) {
    if (!uniqueTools.has(requiredTool)) {
      reasons.push(
        `Profile capability.tools for version "${value.identity.version}" must explicitly grant "${requiredTool}"; knowledge selection and agent code grant zero capabilities.`,
      )
    }
  }

  if (uniqueTools.size !== value.capability.tools.length) {
    reasons.push('Profile capability.tools must not contain duplicate entries.')
  }

  const disallowedTools = [...uniqueTools].filter((tool) => !approvedToolSet.has(tool))
  if (disallowedTools.length > 0) {
    reasons.push(
      `Profile capability.tools includes unapproved tool grant(s): ${disallowedTools.sort().join(', ')}.`,
    )
  }

  if (value.capability.mounts.length > 0) {
    reasons.push(
      'Profile capability.mounts must be empty (zero filesystem mounts granted for offline deterministic execution).',
    )
  }

  if (value.capability.network.granted_destinations.length > 0) {
    reasons.push(
      'Profile capability.network.granted_destinations must be empty (zero external network egress).',
    )
  }

  if (value.capability.credentials.length > 0) {
    reasons.push(
      'Profile capability.credentials must be empty for offline deterministic read-only execution.',
    )
  }

  if (value.knowledge.selection.trim().length === 0) {
    reasons.push('Profile knowledge.selection must be a non-empty named knowledge reference.')
  }

  if (reasons.length > 0) {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(reasons),
    })
  }

  const digest = computeExecutionProfileDigest(value)
  const grantedTools = Object.freeze([...expectedToolsForVersion])
  const grantedCapabilities = Object.freeze(grantedTools.map((tool) => CAPABILITY_BY_TOOL[tool]))
  return Object.freeze({
    ok: true,
    profile: deepFreeze(structuredClone(value)),
    profileDigest: digest,
    grantedTool: HOME_STATUS_REQUIRED_TOOL,
    grantedCapability: HOME_STATUS_REQUIRED_CAPABILITY,
    grantedTools,
    grantedCapabilities,
  })
}

export interface ValidatedTrustedAgentRunContext {
  readonly runId: CorrelationIdT
  readonly profile: ExecutionProfileT
  readonly profileDigest: DigestT
  readonly grantedTools: readonly HomeStatusApprovedTool[]
  readonly delegatedActorSub: PrincipalSubT
  readonly correlationId: CorrelationIdT
  readonly requestId?: CorrelationIdT
  readonly causationId?: CorrelationIdT
}

export type TrustedRunContextValidationResult =
  | {
      readonly ok: true
      readonly value: ValidatedTrustedAgentRunContext
    }
  | {
      readonly ok: false
      readonly reasons: readonly string[]
      readonly evidence: HomeStatusRunEvidence
    }

function safeIdOrUnknown(raw: unknown): string {
  const parsed = CorrelationId.safeParse(raw)
  return parsed.success ? parsed.data : 'unknown'
}

function safeOptionalId(raw: unknown): string | undefined {
  const parsed = CorrelationId.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

function extractFallbackEvidence(rawContext: unknown): HomeStatusRunEvidence {
  if (!isPlainRecord(rawContext)) {
    return Object.freeze({
      runId: 'unknown',
      profileName: 'unknown',
      profileVersion: 'unknown',
      profileDigest: 'unknown',
      principalSub: 'unknown',
      delegatedActorSub: undefined,
      correlationId: 'unknown',
      requestId: undefined,
      causationId: undefined,
      authorizedResourceId: undefined,
      canonicalSourceEntityIds: Object.freeze([]),
      outcomeKind: 'profile_denied' as const,
    })
  }

  const rawProfile = rawContext['profile']
  const parsedProfile =
    isPlainRecord(rawProfile) && inspectObjectSafety(rawProfile) === 'ok'
      ? ExecutionProfile.safeParse(rawProfile)
      : undefined
  const profileName = parsedProfile?.success ? parsedProfile.data.identity.name : 'unknown'
  const profileVersion = parsedProfile?.success ? parsedProfile.data.identity.version : 'unknown'
  const principalSub = parsedProfile?.success ? parsedProfile.data.principal.sub : 'unknown'
  const parsedDigest = Digest.safeParse(rawContext['profileDigest'])
  const profileDigest = parsedDigest.success ? parsedDigest.data : 'unknown'
  const rawActor = rawContext['delegatedActorSub']
  const delegatedActorSub =
    typeof rawActor === 'string' && HUMAN_ACTOR_SUB_RE.test(rawActor) ? rawActor : undefined

  return Object.freeze({
    runId: safeIdOrUnknown(rawContext['runId']),
    profileName,
    profileVersion,
    profileDigest,
    principalSub,
    delegatedActorSub,
    correlationId: safeIdOrUnknown(rawContext['correlationId']),
    requestId: safeOptionalId(rawContext['requestId']),
    causationId: safeOptionalId(rawContext['causationId']),
    authorizedResourceId: undefined,
    canonicalSourceEntityIds: Object.freeze([]),
    outcomeKind: 'profile_denied' as const,
  })
}

/**
 * Validates the programmatic `TrustedAgentRunContext` supplied by the offline
 * harness before any intent resolution or SDK invocation occurs.
 */
export function validateTrustedAgentRunContext(
  rawContext: unknown,
): TrustedRunContextValidationResult {
  const fallbackEvidence = extractFallbackEvidence(rawContext)

  if (!isPlainRecord(rawContext)) {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(['TrustedAgentRunContext must be a plain object.']),
      evidence: fallbackEvidence,
    })
  }

  const contextSafety = inspectObjectSafety(rawContext)
  if (contextSafety === 'circular') {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(['TrustedAgentRunContext must not contain circular references.']),
      evidence: fallbackEvidence,
    })
  }
  if (contextSafety === 'forbidden_key') {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(['TrustedAgentRunContext must not contain prototype keys.']),
      evidence: fallbackEvidence,
    })
  }

  const reasons: string[] = []

  for (const key of Object.keys(rawContext)) {
    if (!ALLOWED_RUN_CONTEXT_KEYS.has(key)) {
      reasons.push(`Unexpected field on TrustedAgentRunContext: "${key}".`)
    }
  }

  const parsedRunId = CorrelationId.safeParse(rawContext['runId'])
  if (!parsedRunId.success) {
    reasons.push('runContext.runId must be a valid safe correlation identifier.')
  }

  const parsedCorrelationId = CorrelationId.safeParse(rawContext['correlationId'])
  if (!parsedCorrelationId.success) {
    reasons.push('runContext.correlationId must be a valid safe correlation identifier.')
  }

  let requestId: CorrelationIdT | undefined
  if (rawContext['requestId'] !== undefined) {
    const parsedRequestId = CorrelationId.safeParse(rawContext['requestId'])
    if (!parsedRequestId.success) {
      reasons.push('runContext.requestId must be a valid safe correlation identifier.')
    } else {
      requestId = parsedRequestId.data
    }
  }

  let causationId: CorrelationIdT | undefined
  if (rawContext['causationId'] !== undefined) {
    const parsedCausationId = CorrelationId.safeParse(rawContext['causationId'])
    if (!parsedCausationId.success) {
      reasons.push('runContext.causationId must be a valid safe correlation identifier.')
    } else {
      causationId = parsedCausationId.data
    }
  }

  const profileValidation = validateHomeStatusProfileGrant(rawContext['profile'])
  if (!profileValidation.ok) {
    reasons.push(...profileValidation.reasons)
  }

  const parsedDigest = Digest.safeParse(rawContext['profileDigest'])
  if (!parsedDigest.success) {
    reasons.push('runContext.profileDigest must be a valid sha256:<64 hex> digest.')
  } else if (profileValidation.ok && parsedDigest.data !== profileValidation.profileDigest) {
    reasons.push(
      'runContext.profileDigest does not match the computed digest of runContext.profile.',
    )
  }

  const parsedActor = PrincipalSub.safeParse(rawContext['delegatedActorSub'])
  if (!parsedActor.success || !HUMAN_ACTOR_SUB_RE.test(parsedActor.data)) {
    reasons.push(
      'runContext.delegatedActorSub must be a valid human user subject (e.g. "user:homeowner") because actor_required is true.',
    )
  } else if (profileValidation.ok && parsedActor.data === profileValidation.profile.principal.sub) {
    reasons.push('runContext.delegatedActorSub must not match the agent principal identity.')
  }

  if (
    reasons.length > 0 ||
    !parsedRunId.success ||
    !parsedCorrelationId.success ||
    !profileValidation.ok ||
    !parsedDigest.success ||
    !parsedActor.success
  ) {
    return Object.freeze({
      ok: false,
      reasons: Object.freeze(reasons),
      evidence: fallbackEvidence,
    })
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      runId: parsedRunId.data,
      profile: profileValidation.profile,
      profileDigest: profileValidation.profileDigest,
      grantedTools: profileValidation.grantedTools,
      delegatedActorSub: parsedActor.data,
      correlationId: parsedCorrelationId.data,
      ...(requestId !== undefined ? { requestId } : {}),
      ...(causationId !== undefined ? { causationId } : {}),
    }),
  })
}

/** Ensures both bundled profiles pass their own grant checks at load time. */
const SELF_CHECK = validateHomeStatusProfileGrant(CACHED_HOME_STATUS_PROFILE)
if (!SELF_CHECK.ok) {
  throw new Error(
    `Bundled home-status v1.0.0 execution profile failed validation: ${SELF_CHECK.reasons.join('; ')}`,
  )
}

const SELF_CHECK_V1_1 = validateHomeStatusProfileGrant(CACHED_HOME_STATUS_PROFILE_V1_1)
if (!SELF_CHECK_V1_1.ok) {
  throw new Error(
    `Bundled home-status v1.1.0 execution profile failed validation: ${SELF_CHECK_V1_1.reasons.join('; ')}`,
  )
}
