#!/usr/bin/env node
/**
 * Reproducible, disposable OpenFGA SQLite benchmark driver (ADR-0026 O3).
 *
 * Loads the ACTUAL canonical household authorization model
 * (`services/control-plane/src/authorization/household-model.fga`, schema 1.1,
 * version 1.0.0), converts it to OpenFGA's JSON authorization-model payload,
 * writes canonical household tuples plus configurable synthetic household
 * tuples, measures Check latency percentiles, concurrent Check + tuple
 * revocation latency, and clean restart persistence, and compares measured
 * resource/latency metrics against ADR-0026's 256 MiB / 0.5 CPU target caps.
 *
 * SAFETY:
 * - Refuses non-loopback `--base-url` targets unless `--allow-non-loopback` is
 *   explicitly passed.
 * - Uses Node.js standard library only (zero third-party dependencies).
 * - Never logs or writes raw authentication key bytes into reports.
 */

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..', '..', '..')
export const DEFAULT_MODEL_PATH = resolve(
  DEFAULT_REPO_ROOT,
  'services/control-plane/src/authorization/household-model.fga',
)

const CONDITION_TYPE_MAP = Object.freeze({
  string: 'TYPE_NAME_STRING',
  int: 'TYPE_NAME_INT',
  uint: 'TYPE_NAME_UINT',
  double: 'TYPE_NAME_DOUBLE',
  bool: 'TYPE_NAME_BOOL',
  timestamp: 'TYPE_NAME_TIMESTAMP',
  duration: 'TYPE_NAME_DURATION',
  ipaddress: 'TYPE_NAME_IPADDRESS',
})

const REQUIRED_HOUSEHOLD_TYPES = Object.freeze([
  'user',
  'service',
  'capability_class',
  'agent',
  'home',
  'area',
  'device',
  'entity',
])

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export const DEFAULT_THRESHOLDS = Object.freeze({
  memoryCapMib: 256,
  cpuCapCores: 0.5,
  checkP99TargetMs: 50,
  sqliteFootprintTargetMib: 50,
  maxConcurrentErrors: 0,
})

/**
 * Injective OpenFGA identifier encoder matching
 * `services/control-plane/src/authorization/model.ts`.
 */
export function encodeFgaId(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new Error('OpenFGA identifier must be a non-empty string')
  }
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '%') out += '%25'
    else if (ch === ':') out += '%3A'
    else if (ch === '#') out += '%23'
    else if (ch === '@') out += '%40'
    else if (ch === '*') out += '%2A'
    else out += ch
  }
  return out
}

export function fgaRef(type, id) {
  return `${type}:${encodeFgaId(id)}`
}

function parseDirectTypeList(bracketed) {
  const inner = bracketed.slice(1, -1).trim()
  if (inner.length === 0) {
    throw new Error('Empty direct type restriction list [] in .fga DSL')
  }
  const results = []
  for (const rawEntry of inner.split(',')) {
    const entry = rawEntry.trim()
    if (entry.length === 0) continue
    const withMatch =
      /^([a-z][a-z0-9_]*)(?:#([a-z][a-z0-9_]*))?(?:\s+with\s+([a-z][a-z0-9_]*))?$/u.exec(entry)
    if (!withMatch) {
      throw new Error(`Unsupported direct type restriction in .fga DSL: "${entry}"`)
    }
    const item = { type: withMatch[1] }
    if (withMatch[2] !== undefined) {
      item.relation = withMatch[2]
    }
    if (withMatch[3] !== undefined) {
      item.condition = withMatch[3]
    }
    results.push(item)
  }
  return results
}

function parseRewriteAtom(rawAtom) {
  const atom = rawAtom.trim()
  if (atom.startsWith('[') && atom.endsWith(']')) {
    return {
      node: { this: {} },
      directTypes: parseDirectTypeList(atom),
    }
  }
  const ttuMatch = /^([a-z][a-z0-9_]*)\s+from\s+([a-z][a-z0-9_]*)$/u.exec(atom)
  if (ttuMatch) {
    return {
      node: {
        tupleToUserset: {
          tupleset: { relation: ttuMatch[2] },
          computedUserset: { relation: ttuMatch[1] },
        },
      },
      directTypes: [],
    }
  }
  if (/^[a-z][a-z0-9_]*$/u.test(atom)) {
    return {
      node: { computedUserset: { relation: atom } },
      directTypes: [],
    }
  }
  throw new Error(`Unsupported relation rewrite term in .fga DSL: "${atom}"`)
}

function splitTopLevelOperator(expr, operator) {
  const parts = []
  let depth = 0
  let current = ''
  const needle = ` ${operator} `
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]
    if (ch === '[' || ch === '(') depth += 1
    else if (ch === ']' || ch === ')') {
      depth -= 1
      if (depth < 0) {
        throw new Error(`Unbalanced closing delimiter in .fga rewrite expression: "${expr}"`)
      }
    }
    if (depth === 0 && expr.slice(i, i + needle.length) === needle) {
      parts.push(current.trim())
      current = ''
      i += needle.length - 1
      continue
    }
    current += ch
  }
  if (depth !== 0) {
    throw new Error(`Unbalanced opening delimiter in .fga rewrite expression: "${expr}"`)
  }
  parts.push(current.trim())
  return parts
}

function stripOuterParens(raw) {
  let expr = raw.trim()
  while (expr.startsWith('(') && expr.endsWith(')')) {
    let depth = 0
    let wrapsAll = true
    for (let i = 0; i < expr.length; i += 1) {
      const ch = expr[i]
      if (ch === '(' || ch === '[') depth += 1
      else if (ch === ')' || ch === ']') depth -= 1
      if (depth === 0 && i < expr.length - 1) {
        wrapsAll = false
        break
      }
    }
    if (!wrapsAll) break
    expr = expr.slice(1, -1).trim()
  }
  return expr
}

function parseRewriteExpr(rawExpr) {
  const expr = stripOuterParens(rawExpr)
  if (expr.length === 0) {
    throw new Error('Empty relation rewrite expression in .fga DSL')
  }
  const orParts = splitTopLevelOperator(expr, 'or')
  if (orParts.length > 1) {
    const directTypes = []
    const child = []
    for (const part of orParts) {
      const parsed = parseRewriteExpr(part)
      child.push(parsed.node)
      directTypes.push(...parsed.directTypes)
    }
    return { node: { union: { child } }, directTypes }
  }
  const andParts = splitTopLevelOperator(expr, 'and')
  if (andParts.length > 1) {
    const directTypes = []
    const child = []
    for (const part of andParts) {
      const parsed = parseRewriteExpr(part)
      child.push(parsed.node)
      directTypes.push(...parsed.directTypes)
    }
    return { node: { intersection: { child } }, directTypes }
  }
  const diffParts = splitTopLevelOperator(expr, 'but not')
  if (diffParts.length > 1) {
    if (diffParts.length !== 2) {
      throw new Error(`Ambiguous chained "but not" without parentheses in .fga DSL: "${expr}"`)
    }
    const base = parseRewriteExpr(diffParts[0])
    const subtract = parseRewriteExpr(diffParts[1])
    return {
      node: { difference: { base: base.node, subtract: subtract.node } },
      directTypes: [...base.directTypes, ...subtract.directTypes],
    }
  }
  return parseRewriteAtom(expr)
}

/**
 * Converts canonical OpenFGA `schema 1.1` `.fga` DSL text into the exact
 * JSON body expected by `POST /stores/{store_id}/authorization-models`.
 */
export function parseFgaDslToOpenFgaJson(dslText) {
  if (typeof dslText !== 'string' || dslText.trim().length === 0) {
    throw new Error('OpenFGA .fga DSL text is empty')
  }
  const rawLines = dslText.replace(/\r\n/gu, '\n').split('\n')
  const lines = []
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue
    lines.push({ raw: rawLine, trimmed, indent: rawLine.length - rawLine.trimStart().length })
  }

  let idx = 0
  if (lines[idx]?.trimmed !== 'model') {
    throw new Error('Expected top-level "model" declaration in .fga DSL')
  }
  idx += 1
  if (!lines[idx]?.trimmed.startsWith('schema ')) {
    throw new Error('Expected "schema <version>" declaration after "model"')
  }
  const schemaVersion = lines[idx].trimmed.slice('schema '.length).trim()
  if (schemaVersion !== '1.1') {
    throw new Error(`Expected schema 1.1 in canonical household model, got "${schemaVersion}"`)
  }
  idx += 1

  const typeDefinitions = []
  const conditions = {}

  while (idx < lines.length) {
    const line = lines[idx]
    if (line.trimmed.startsWith('type ')) {
      const typeName = line.trimmed.slice('type '.length).trim()
      idx += 1
      const relations = {}
      const metadataRelations = {}
      let hasRelations = false
      if (lines[idx]?.trimmed === 'relations' && lines[idx].indent > line.indent) {
        hasRelations = true
        const relBlockIndent = lines[idx].indent
        idx += 1
        while (idx < lines.length && lines[idx].indent > relBlockIndent) {
          const relLine = lines[idx].trimmed
          const match = /^define\s+([a-z][a-z0-9_]*)\s*:\s*(.+)$/u.exec(relLine)
          if (!match) {
            throw new Error(`Invalid relation definition in .fga DSL: "${relLine}"`)
          }
          const relName = match[1]
          const parsed = parseRewriteExpr(match[2])
          relations[relName] = parsed.node
          metadataRelations[relName] =
            parsed.directTypes.length > 0 ? { directly_related_user_types: parsed.directTypes } : {}
          idx += 1
        }
      }
      if (hasRelations) {
        typeDefinitions.push({
          type: typeName,
          relations,
          metadata: {
            relations: metadataRelations,
          },
        })
      } else {
        typeDefinitions.push({ type: typeName })
      }
      continue
    }

    if (line.trimmed.startsWith('condition ')) {
      const headerMatch = /^condition\s+([a-z][a-z0-9_]*)\s*\(([^)]+)\)\s*\{\s*(.*)$/u.exec(
        line.trimmed,
      )
      if (!headerMatch) {
        throw new Error(`Invalid condition header in .fga DSL: "${line.trimmed}"`)
      }
      const condName = headerMatch[1]
      const paramsRaw = headerMatch[2]
      let remainder = headerMatch[3].trim()
      const parameters = {}
      for (const paramEntry of paramsRaw.split(',')) {
        const [pName, pType] = paramEntry.split(':').map((s) => s.trim())
        const mapped = CONDITION_TYPE_MAP[pType]
        if (!pName || !mapped) {
          throw new Error(`Unsupported condition parameter "${paramEntry}" in "${condName}"`)
        }
        parameters[pName] = { type_name: mapped }
      }
      let expression = ''
      if (remainder.endsWith('}')) {
        expression = remainder.slice(0, -1).trim()
        idx += 1
      } else {
        const bodyParts = remainder.length > 0 ? [remainder] : []
        idx += 1
        while (idx < lines.length && lines[idx].trimmed !== '}') {
          bodyParts.push(lines[idx].trimmed)
          idx += 1
        }
        if (lines[idx]?.trimmed !== '}') {
          throw new Error(`Unterminated condition block "${condName}" in .fga DSL`)
        }
        idx += 1
        expression = bodyParts.join(' ').trim()
      }
      conditions[condName] = {
        name: condName,
        expression,
        parameters,
      }
      continue
    }

    throw new Error(`Unexpected top-level statement in .fga DSL: "${line.trimmed}"`)
  }

  const definedTypes = new Set(typeDefinitions.map((td) => td.type))
  for (const required of REQUIRED_HOUSEHOLD_TYPES) {
    if (!definedTypes.has(required)) {
      throw new Error(`Canonical household model is missing required type "${required}"`)
    }
  }
  if (!conditions.not_expired) {
    throw new Error('Canonical household model is missing required condition "not_expired"')
  }

  return {
    schema_version: schemaVersion,
    type_definitions: typeDefinitions,
    conditions,
  }
}

export const BENCHMARK_TIMESTAMPS = Object.freeze({
  activeBeforeExpiry: '2026-08-06T12:00:00Z',
  guestActiveExpiresAt: '2026-08-06T18:00:00Z',
  afterGuestExpiry: '2026-08-06T18:00:01Z',
  guestExpiredAt: '2026-08-06T11:00:00Z',
})

/**
 * Builds canonical household tuples matching
 * `services/control-plane/src/authorization/fixtures.ts` plus optional
 * synthetic household scale tuples (default 200) to match ADR-0026's estimated
 * 100-2,000 single-household graph footprint.
 */
export function buildHouseholdBenchmarkTuples(extraSyntheticTuples = 200) {
  const canonical = [
    // Home -> Area -> Device -> Entity hierarchy
    {
      user: fgaRef('home', 'home:primary'),
      relation: 'parent_home',
      object: fgaRef('area', 'area:garage'),
    },
    {
      user: fgaRef('home', 'home:primary'),
      relation: 'parent_home',
      object: fgaRef('area', 'area:front-entry'),
    },
    {
      user: fgaRef('area', 'area:garage'),
      relation: 'parent_area',
      object: fgaRef('device', 'door:garage-main'),
    },
    {
      user: fgaRef('capability_class', 'capability:garage_door'),
      relation: 'capability_class',
      object: fgaRef('device', 'door:garage-main'),
    },
    {
      user: fgaRef('area', 'area:garage'),
      relation: 'parent_area',
      object: fgaRef('device', 'door:garage-left'),
    },
    {
      user: fgaRef('capability_class', 'capability:garage_door'),
      relation: 'capability_class',
      object: fgaRef('device', 'door:garage-left'),
    },
    {
      user: fgaRef('device', 'door:garage-main'),
      relation: 'parent_device',
      object: fgaRef('entity', 'entity:garage-main-cover'),
    },
    {
      user: fgaRef('capability_class', 'capability:garage_door'),
      relation: 'capability_class',
      object: fgaRef('entity', 'entity:garage-main-cover'),
    },
    {
      user: fgaRef('area', 'area:garage'),
      relation: 'parent_area',
      object: fgaRef('device', 'sensor:garage-temp'),
    },
    {
      user: fgaRef('capability_class', 'capability:sensor'),
      relation: 'capability_class',
      object: fgaRef('device', 'sensor:garage-temp'),
    },
    {
      user: fgaRef('area', 'area:front-entry'),
      relation: 'parent_area',
      object: fgaRef('device', 'lock:front-door'),
    },
    {
      user: fgaRef('capability_class', 'capability:lock'),
      relation: 'capability_class',
      object: fgaRef('device', 'lock:front-door'),
    },
    {
      user: fgaRef('area', 'area:front-entry'),
      relation: 'parent_area',
      object: fgaRef('device', 'camera:front-porch'),
    },
    {
      user: fgaRef('capability_class', 'capability:camera'),
      relation: 'capability_class',
      object: fgaRef('device', 'camera:front-porch'),
    },

    // Household roles
    {
      user: fgaRef('user', 'user:homeowner'),
      relation: 'owner',
      object: fgaRef('home', 'home:primary'),
    },
    {
      user: fgaRef('user', 'user:resident-member'),
      relation: 'member',
      object: fgaRef('home', 'home:primary'),
    },
    {
      user: fgaRef('user', 'user:garage-area-helper'),
      relation: 'member',
      object: fgaRef('area', 'area:garage'),
    },

    // Time-bounded guests
    {
      user: fgaRef('user', 'user:guest-active'),
      relation: 'guest',
      object: fgaRef('home', 'home:primary'),
      condition: {
        name: 'not_expired',
        context: { expires_at: BENCHMARK_TIMESTAMPS.guestActiveExpiresAt },
      },
    },
    {
      user: fgaRef('user', 'user:guest-active'),
      relation: 'sensitive_reader',
      object: fgaRef('device', 'door:garage-main'),
      condition: {
        name: 'not_expired',
        context: { expires_at: BENCHMARK_TIMESTAMPS.guestActiveExpiresAt },
      },
    },
    {
      user: fgaRef('user', 'user:guest-expired'),
      relation: 'guest',
      object: fgaRef('home', 'home:primary'),
      condition: {
        name: 'not_expired',
        context: { expires_at: BENCHMARK_TIMESTAMPS.guestExpiredAt },
      },
    },
    {
      user: fgaRef('user', 'user:guest-expired'),
      relation: 'sensitive_reader',
      object: fgaRef('device', 'door:garage-main'),
      condition: {
        name: 'not_expired',
        context: { expires_at: BENCHMARK_TIMESTAMPS.guestExpiredAt },
      },
    },

    // Agent delegation & capabilities
    {
      user: fgaRef('user', 'user:homeowner'),
      relation: 'delegated_to',
      object: fgaRef('agent', 'agent:home-status'),
    },
    {
      user: fgaRef('user', 'user:neighbor'),
      relation: 'delegated_to',
      object: fgaRef('agent', 'agent:home-status'),
    },
    {
      user: fgaRef('agent', 'agent:home-status'),
      relation: 'can_invoke_read',
      object: fgaRef('capability_class', 'capability:garage_door'),
    },
    {
      user: fgaRef('agent', 'agent:home-status'),
      relation: 'can_invoke_read',
      object: fgaRef('capability_class', 'capability:sensor'),
    },
    {
      user: fgaRef('agent', 'agent:home-status'),
      relation: 'autonomous_reader',
      object: fgaRef('device', 'sensor:garage-temp'),
    },

    // Local automation service
    {
      user: fgaRef('service', 'service:local-automation'),
      relation: 'local_automation',
      object: fgaRef('area', 'area:garage'),
    },
    {
      user: fgaRef('service', 'service:local-automation'),
      relation: 'can_invoke_actuate_safe',
      object: fgaRef('capability_class', 'capability:garage_door'),
    },
  ]

  const extra = []
  const count = Math.max(0, Math.trunc(extraSyntheticTuples))
  for (let i = 0; i < count; i += 1) {
    const roomIdx = i % 10
    const areaId = `area:room-${String(roomIdx).padStart(2, '0')}`
    if (i < 10) {
      extra.push({
        user: fgaRef('home', 'home:primary'),
        relation: 'parent_home',
        object: fgaRef('area', areaId),
      })
    } else {
      const devId = `sensor:bench-${String(i).padStart(4, '0')}`
      extra.push({
        user: fgaRef('area', areaId),
        relation: 'parent_area',
        object: fgaRef('device', devId),
      })
    }
  }

  return [...canonical, ...extra]
}

export function computeLatencyStats(samplesMs) {
  if (!Array.isArray(samplesMs) || samplesMs.length === 0) {
    return { count: 0, min_ms: 0, mean_ms: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0, max_ms: 0 }
  }
  const sorted = [...samplesMs].sort((a, b) => a - b)
  const percentile = (p) => {
    const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
    return Number(sorted[rank].toFixed(3))
  }
  const sum = sorted.reduce((acc, v) => acc + v, 0)
  return {
    count: sorted.length,
    min_ms: Number(sorted[0].toFixed(3)),
    mean_ms: Number((sum / sorted.length).toFixed(3)),
    p50_ms: percentile(50),
    p95_ms: percentile(95),
    p99_ms: percentile(99),
    max_ms: Number(sorted[sorted.length - 1].toFixed(3)),
  }
}

export function assertLoopbackUrl(rawUrl, allowNonLoopback = false) {
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported base URL protocol: ${parsed.protocol}`)
  }
  if (!allowNonLoopback && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Refusing non-loopback target host "${parsed.hostname}" without --allow-non-loopback`,
    )
  }
  return parsed.toString().replace(/\/$/u, '')
}

class OpenFgaHttpClient {
  constructor(baseUrl, authKey) {
    this.baseUrl = baseUrl
    this.authKey = authKey
  }

  async request(method, path, body = undefined) {
    const headers = { Accept: 'application/json' }
    if (this.authKey) {
      headers['Authorization'] = `Bearer ${this.authKey}`
    }
    let payload
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: payload,
    })
    const text = await res.text()
    let json
    try {
      json = text.length > 0 ? JSON.parse(text) : {}
    } catch {
      json = { raw: text }
    }
    if (!res.ok) {
      throw new Error(`OpenFGA HTTP ${res.status} ${method} ${path}: ${JSON.stringify(json)}`)
    }
    return json
  }

  healthz() {
    return this.request('GET', '/healthz')
  }

  createStore(name) {
    return this.request('POST', '/stores', { name })
  }

  writeAuthorizationModel(storeId, modelJson) {
    return this.request(
      'POST',
      `/stores/${encodeURIComponent(storeId)}/authorization-models`,
      modelJson,
    )
  }

  readAuthorizationModel(storeId, modelId) {
    return this.request(
      'GET',
      `/stores/${encodeURIComponent(storeId)}/authorization-models/${encodeURIComponent(modelId)}`,
    )
  }

  writeTuples(storeId, modelId, { writes = [], deletes = [] }) {
    const body = { authorization_model_id: modelId }
    if (writes.length > 0) body.writes = { tuple_keys: writes }
    if (deletes.length > 0) body.deletes = { tuple_keys: deletes }
    return this.request('POST', `/stores/${encodeURIComponent(storeId)}/write`, body)
  }

  check(storeId, modelId, tupleKey, context = undefined) {
    const body = {
      authorization_model_id: modelId,
      tuple_key: tupleKey,
    }
    if (context !== undefined) {
      body.context = context
    }
    return this.request('POST', `/stores/${encodeURIComponent(storeId)}/check`, body)
  }
}

export function buildCheckScenarios() {
  return [
    {
      name: 'delegated_permit',
      description: '3-step delegated household garage-door read (homeowner -> agent:home-status)',
      steps: [
        {
          tupleKey: {
            user: fgaRef('user', 'user:homeowner'),
            relation: 'can_act_for',
            object: fgaRef('agent', 'agent:home-status'),
          },
          expectedAllowed: true,
        },
        {
          tupleKey: {
            user: fgaRef('agent', 'agent:home-status'),
            relation: 'can_invoke_read',
            object: fgaRef('capability_class', 'capability:garage_door'),
          },
          expectedAllowed: true,
        },
        {
          tupleKey: {
            user: fgaRef('user', 'user:homeowner'),
            relation: 'can_read_sensitive',
            object: fgaRef('device', 'door:garage-main'),
          },
          expectedAllowed: true,
        },
      ],
    },
    {
      name: 'unauthorized_deny',
      description: 'Unauthorized neighbor denied sensitive garage-door read',
      steps: [
        {
          tupleKey: {
            user: fgaRef('user', 'user:neighbor'),
            relation: 'can_read_sensitive',
            object: fgaRef('device', 'door:garage-main'),
          },
          expectedAllowed: false,
        },
      ],
    },
    {
      name: 'autonomous_deny',
      description: 'Autonomous agent unconditionally denied sensitive garage-door read',
      steps: [
        {
          tupleKey: {
            user: fgaRef('agent', 'agent:home-status'),
            relation: 'can_read_sensitive',
            object: fgaRef('device', 'door:garage-main'),
          },
          expectedAllowed: false,
        },
      ],
    },
    {
      name: 'guest_expiry_active_permit',
      description: 'Time-bounded guest permitted before expires_at via not_expired condition',
      steps: [
        {
          tupleKey: {
            user: fgaRef('user', 'user:guest-active'),
            relation: 'can_read_sensitive',
            object: fgaRef('device', 'door:garage-main'),
          },
          context: { requested_at: BENCHMARK_TIMESTAMPS.activeBeforeExpiry },
          expectedAllowed: true,
        },
      ],
    },
    {
      name: 'guest_expiry_expired_deny',
      description: 'Time-bounded guest denied after expires_at via not_expired condition',
      steps: [
        {
          tupleKey: {
            user: fgaRef('user', 'user:guest-active'),
            relation: 'can_read_sensitive',
            object: fgaRef('device', 'door:garage-main'),
          },
          context: { requested_at: BENCHMARK_TIMESTAMPS.afterGuestExpiry },
          expectedAllowed: false,
        },
      ],
    },
  ]
}

async function runScenarioOnce(client, storeId, modelId, scenario) {
  const started = performance.now()
  for (const step of scenario.steps) {
    const resp = await client.check(storeId, modelId, step.tupleKey, step.context)
    if (Boolean(resp.allowed) !== step.expectedAllowed) {
      throw new Error(
        `Correctness mismatch in scenario "${scenario.name}": expected allowed=${String(
          step.expectedAllowed,
        )}, got ${String(resp.allowed)} for (${step.tupleKey.user}, ${step.tupleKey.relation}, ${step.tupleKey.object})`,
      )
    }
  }
  return performance.now() - started
}

async function runBenchmarkPhase(client, options) {
  const dslText = readFileSync(options.modelPath, 'utf8')
  const modelSha256 = createHash('sha256').update(dslText, 'utf8').digest('hex')
  const modelJson = parseFgaDslToOpenFgaJson(dslText)

  const healthStart = performance.now()
  await client.healthz()
  const healthProbeMs = Number((performance.now() - healthStart).toFixed(3))

  const storeStart = performance.now()
  const storeResp = await client.createStore('household-benchmark')
  const storeId = storeResp.id
  if (typeof storeId !== 'string' || storeId.length === 0) {
    throw new Error('OpenFGA POST /stores response missing store id')
  }
  const modelResp = await client.writeAuthorizationModel(storeId, modelJson)
  const modelId = modelResp.authorization_model_id
  if (typeof modelId !== 'string' || modelId.length === 0) {
    throw new Error('OpenFGA POST /authorization-models response missing authorization_model_id')
  }
  const modelLoadMs = Number((performance.now() - storeStart).toFixed(3))

  const tuples = buildHouseholdBenchmarkTuples(options.extraTuples)
  const tupleStart = performance.now()
  const batchSize = 40
  for (let i = 0; i < tuples.length; i += batchSize) {
    await client.writeTuples(storeId, modelId, { writes: tuples.slice(i, i + batchSize) })
  }
  const tupleLoadMs = Number((performance.now() - tupleStart).toFixed(3))

  // Autonomous non-sensitive sanity verification
  const nonSensResp = await client.check(storeId, modelId, {
    user: fgaRef('agent', 'agent:home-status'),
    relation: 'can_read_nonsensitive',
    object: fgaRef('device', 'sensor:garage-temp'),
  })
  if (nonSensResp.allowed !== true) {
    throw new Error('Sanity check failed: autonomous non-sensitive sensor read should be allowed')
  }

  const scenarios = buildCheckScenarios()
  // Warmup
  for (const scenario of scenarios) {
    for (let w = 0; w < options.warmup; w += 1) {
      await runScenarioOnce(client, storeId, modelId, scenario)
    }
  }

  const scenarioResults = {}
  const allSamples = []
  for (const scenario of scenarios) {
    const samples = []
    for (let i = 0; i < options.iterations; i += 1) {
      const elapsed = await runScenarioOnce(client, storeId, modelId, scenario)
      samples.push(elapsed)
      allSamples.push(elapsed)
    }
    scenarioResults[scenario.name] = {
      description: scenario.description,
      step_count: scenario.steps.length,
      correctness_ok: true,
      ...computeLatencyStats(samples),
    }
  }

  // Concurrent Check + tuple revocation latency test
  const revocableTuple = {
    user: fgaRef('user', 'user:guest-revoke-bench'),
    relation: 'sensitive_reader',
    object: fgaRef('device', 'door:garage-main'),
  }
  await client.writeTuples(storeId, modelId, { writes: [revocableTuple] })
  const preRevoke = await client.check(storeId, modelId, {
    user: revocableTuple.user,
    relation: 'can_read_sensitive',
    object: revocableTuple.object,
  })
  if (preRevoke.allowed !== true) {
    throw new Error('Pre-revocation check for revocable guest tuple must return allowed=true')
  }

  const concurrentSamples = []
  let concurrentErrors = 0
  let stopReaders = false
  const readerWorkers = []
  for (let w = 0; w < options.concurrency; w += 1) {
    readerWorkers.push(
      (async () => {
        let localIter = 0
        while (!stopReaders && localIter < Math.max(10, options.iterations)) {
          const t0 = performance.now()
          try {
            await client.check(storeId, modelId, {
              user: fgaRef('user', 'user:homeowner'),
              relation: 'can_read_sensitive',
              object: fgaRef('device', 'door:garage-main'),
            })
            concurrentSamples.push(performance.now() - t0)
          } catch {
            concurrentErrors += 1
          }
          localIter += 1
        }
      })(),
    )
  }

  // Execute tuple deletion concurrently against active readers
  const revokeStart = performance.now()
  await client.writeTuples(storeId, modelId, { deletes: [revocableTuple] })
  const revocationWriteMs = Number((performance.now() - revokeStart).toFixed(3))

  const postRevokeStart = performance.now()
  const postRevoke = await client.check(storeId, modelId, {
    user: revocableTuple.user,
    relation: 'can_read_sensitive',
    object: revocableTuple.object,
  })
  const postRevokeCheckMs = Number((performance.now() - postRevokeStart).toFixed(3))
  stopReaders = true
  await Promise.all(readerWorkers)

  if (postRevoke.allowed !== false) {
    throw new Error('Post-revocation check MUST return allowed=false immediately after delete')
  }

  return {
    store_id: storeId,
    authorization_model_id: modelId,
    model_sha256: modelSha256,
    model_path: options.modelPath,
    model_schema_version: modelJson.schema_version,
    model_type_count: modelJson.type_definitions.length,
    tuple_count: tuples.length,
    health_probe_ms: healthProbeMs,
    model_load_ms: modelLoadMs,
    tuple_load_ms: tupleLoadMs,
    scenarios: scenarioResults,
    aggregate_check_latency: computeLatencyStats(allSamples),
    concurrent_revocation: {
      concurrency: options.concurrency,
      revocation_write_ms: revocationWriteMs,
      post_revocation_check_ms: postRevokeCheckMs,
      post_revocation_allowed: postRevoke.allowed,
      concurrent_check_errors: concurrentErrors,
      concurrent_check_latency: computeLatencyStats(concurrentSamples),
    },
  }
}

async function runRestartVerificationPhase(client, state) {
  const started = performance.now()
  const modelResp = await client.readAuthorizationModel(
    state.store_id,
    state.authorization_model_id,
  )
  const retrievedModel = modelResp.authorization_model ?? modelResp
  if (!retrievedModel || retrievedModel.schema_version !== '1.1') {
    throw new Error('Restart verification failed: pinned authorization model not readable')
  }

  const scenarios = buildCheckScenarios()
  for (const scenario of scenarios) {
    await runScenarioOnce(client, state.store_id, state.authorization_model_id, scenario)
  }

  const revokedResp = await client.check(state.store_id, state.authorization_model_id, {
    user: fgaRef('user', 'user:guest-revoke-bench'),
    relation: 'can_read_sensitive',
    object: fgaRef('device', 'door:garage-main'),
  })
  if (revokedResp.allowed !== false) {
    throw new Error('Restart verification failed: revoked guest tuple reappeared after restart')
  }

  return {
    verified: true,
    model_persisted: true,
    revocation_persisted: true,
    scenarios_verified: scenarios.length,
    verification_ms: Number((performance.now() - started).toFixed(3)),
  }
}

export function evaluateThresholds(report, thresholds) {
  const checks = []
  const addCheck = (name, actual, limit, passed, note = '') => {
    checks.push({ name, actual, limit, passed, ...(note ? { note } : {}) })
  }

  const allCorrect = Object.values(report.benchmark.scenarios).every((s) => s.correctness_ok)
  addCheck('scenario_correctness', allCorrect, true, allCorrect)

  const concurrentErrors = report.benchmark.concurrent_revocation.concurrent_check_errors
  addCheck(
    'concurrent_check_errors',
    concurrentErrors,
    thresholds.maxConcurrentErrors,
    concurrentErrors <= thresholds.maxConcurrentErrors,
  )

  const postRevokeAllowed = report.benchmark.concurrent_revocation.post_revocation_allowed
  addCheck('post_revocation_denied', postRevokeAllowed === false, true, postRevokeAllowed === false)

  const p99Ms = report.benchmark.aggregate_check_latency.p99_ms
  addCheck(
    'aggregate_check_p99_ms',
    p99Ms,
    thresholds.checkP99TargetMs,
    p99Ms <= thresholds.checkP99TargetMs,
    report.environment.emulated ? 'QEMU emulation inflates latency relative to native Pi 5' : '',
  )

  const requireContainerRss = report.restart_persistence !== null
  if (report.resources.idle_rss_mib !== null || requireContainerRss) {
    const idleRss = report.resources.idle_rss_mib
    const validPositive = typeof idleRss === 'number' && Number.isFinite(idleRss) && idleRss > 0
    addCheck(
      'idle_rss_mib',
      idleRss,
      thresholds.memoryCapMib,
      validPositive && idleRss <= thresholds.memoryCapMib,
      validPositive ? '' : 'RSS_UNMEASURED_OR_ZERO',
    )
  }
  if (report.resources.burst_rss_mib !== null || requireContainerRss) {
    const burstRss = report.resources.burst_rss_mib
    const validPositive = typeof burstRss === 'number' && Number.isFinite(burstRss) && burstRss > 0
    addCheck(
      'burst_rss_mib',
      burstRss,
      thresholds.memoryCapMib,
      validPositive && burstRss <= thresholds.memoryCapMib,
      validPositive ? '' : 'RSS_UNMEASURED_OR_ZERO',
    )
  }
  if (report.resources.sqlite_db_bytes !== null) {
    const dbBytes = report.resources.sqlite_db_bytes
    const validDbBytes = typeof dbBytes === 'number' && Number.isFinite(dbBytes) && dbBytes > 0
    addCheck(
      'sqlite_db_bytes',
      dbBytes,
      '> 0',
      validDbBytes,
      validDbBytes ? '' : 'SQLITE_DB_UNMEASURED_OR_ZERO',
    )
  }
  if (report.resources.sqlite_total_mib !== null) {
    const totalMib = report.resources.sqlite_total_mib
    const validTotal = typeof totalMib === 'number' && Number.isFinite(totalMib) && totalMib > 0
    addCheck(
      'sqlite_total_mib',
      totalMib,
      thresholds.sqliteFootprintTargetMib,
      validTotal && totalMib <= thresholds.sqliteFootprintTargetMib,
      validTotal ? '' : 'SQLITE_DB_UNMEASURED_OR_ZERO',
    )
  }
  if (report.restart_persistence !== null) {
    addCheck(
      'restart_persistence',
      report.restart_persistence.verified,
      true,
      report.restart_persistence.verified === true,
    )
  }

  return {
    targets: {
      memory_cap_mib: thresholds.memoryCapMib,
      cpu_cap_cores: thresholds.cpuCapCores,
      check_p99_target_ms: thresholds.checkP99TargetMs,
      sqlite_footprint_target_mib: thresholds.sqliteFootprintTargetMib,
      max_concurrent_errors: thresholds.maxConcurrentErrors,
    },
    checks,
    overall_passed: checks.every((c) => c.passed),
  }
}

export function renderMarkdownReport(report) {
  const lines = [
    '# ARM64 OpenFGA SQLite Benchmark Summary (`ADR-0026` Obligation `O3`)',
    '',
    `- **Verdict:** **${report.thresholds.overall_passed ? 'PASS' : 'FAIL'}**`,
    `- **Timestamp (UTC):** \`${report.generated_at_utc}\``,
    `- **Pinned Image:** \`${report.environment.pinned_image}\``,
    `- **Host Architecture:** \`${report.environment.host_arch}\` (emulated: \`${String(report.environment.emulated)}\`)`,
    `- **Resource Caps:** \`${report.resources.container_cpu_limit} CPU\` / \`${report.resources.container_memory_limit_mib} MiB RAM\``,
    `- **Canonical Model:** \`household-model.fga\` (\`schema ${report.benchmark.model_schema_version}\`, \`${report.benchmark.model_type_count}\` types, SHA-256 \`${report.benchmark.model_sha256.slice(0, 16)}...\`)`,
    `- **Seeded Tuples:** \`${report.benchmark.tuple_count}\``,
    '',
    '## Startup & Load Timing',
    '',
    '| Metric | Measured (ms) |',
    '| --- | ---: |',
    `| Container migrate | ${report.timing.migrate_ms ?? 'n/a'} |`,
    `| Container cold start to \`/healthz\` | ${report.timing.cold_start_ms ?? 'n/a'} |`,
    `| Clean restart to \`/healthz\` | ${report.timing.restart_ms ?? 'n/a'} |`,
    `| Model write (\`household-model.fga\`) | ${report.benchmark.model_load_ms} |`,
    `| Tuple load (${report.benchmark.tuple_count} tuples) | ${report.benchmark.tuple_load_ms} |`,
    '',
    '## `Check` Latency by Scenario (Pinned `authorization_model_id`)',
    '',
    '| Scenario | Steps | Count | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Correct |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | :---: |',
  ]

  for (const [name, data] of Object.entries(report.benchmark.scenarios)) {
    lines.push(
      `| \`${name}\` | ${data.step_count} | ${data.count} | ${data.p50_ms} | ${data.p95_ms} | ${data.p99_ms} | ${data.max_ms} | ${data.correctness_ok ? 'PASS' : 'FAIL'} |`,
    )
  }

  const agg = report.benchmark.aggregate_check_latency
  lines.push(
    `| **Aggregate** | — | ${agg.count} | **${agg.p50_ms}** | **${agg.p95_ms}** | **${agg.p99_ms}** | **${agg.max_ms}** | **PASS** |`,
    '',
    '## Concurrent `Check` + Tuple Revocation',
    '',
    `- **Concurrent readers:** \`${report.benchmark.concurrent_revocation.concurrency}\``,
    `- **Revocation delete commit:** \`${report.benchmark.concurrent_revocation.revocation_write_ms} ms\``,
    `- **Immediate post-revocation \`Check\`:** \`allowed=${String(report.benchmark.concurrent_revocation.post_revocation_allowed)}\` (\`${report.benchmark.concurrent_revocation.post_revocation_check_ms} ms\`)`,
    `- **Concurrent reader errors (SQLite busy/lock):** \`${report.benchmark.concurrent_revocation.concurrent_check_errors}\``,
    `- **Concurrent reader p50 / p95 / p99:** \`${report.benchmark.concurrent_revocation.concurrent_check_latency.p50_ms} / ${report.benchmark.concurrent_revocation.concurrent_check_latency.p95_ms} / ${report.benchmark.concurrent_revocation.concurrent_check_latency.p99_ms} ms\``,
    '',
    '## Memory & NVMe SQLite Footprint vs. `ADR-0026` Caps',
    '',
    '| Metric | Measured | Target Cap |',
    '| --- | ---: | ---: |',
    `| Idle RSS | ${report.resources.idle_rss_mib ?? 'n/a'} MiB | <= ${report.thresholds.targets.memory_cap_mib} MiB |`,
    `| Peak Burst RSS | ${report.resources.burst_rss_mib ?? 'n/a'} MiB | <= ${report.thresholds.targets.memory_cap_mib} MiB |`,
    `| SQLite \`.db\` / \`-wal\` / \`-shm\` | ${report.resources.sqlite_db_bytes ?? 'n/a'} / ${report.resources.sqlite_wal_bytes ?? 'n/a'} / ${report.resources.sqlite_shm_bytes ?? 'n/a'} B | — |`,
    `| SQLite Total Footprint | ${report.resources.sqlite_total_mib ?? 'n/a'} MiB | <= ${report.thresholds.targets.sqlite_footprint_target_mib} MiB |`,
    '',
    '## Clean Restart Persistence',
    '',
    report.restart_persistence
      ? `- **Verified:** \`${String(report.restart_persistence.verified)}\` (pinned model persisted: \`${String(report.restart_persistence.model_persisted)}\`, revocation persisted: \`${String(report.restart_persistence.revocation_persisted)}\`, scenarios re-checked: \`${report.restart_persistence.scenarios_verified}\`, elapsed: \`${report.restart_persistence.verification_ms} ms\`)`
      : '- **Verified:** `not_executed` (single-phase HTTP run)',
    '',
    '## Threshold Verdict',
    '',
    '| Check | Actual | Limit | Verdict |',
    '| --- | ---: | ---: | :---: |',
  )

  for (const check of report.thresholds.checks) {
    const verdict = check.passed ? 'PASS' : 'FAIL'
    const verdictCell = check.note ? `${verdict} (${check.note})` : verdict
    lines.push(
      `| \`${check.name}\` | \`${String(check.actual)}\` | \`${String(check.limit)}\` | ${verdictCell} |`,
    )
  }

  lines.push('')
  return lines.join('\n')
}

function parseIntFlag(raw, flag, minValue) {
  if (typeof raw !== 'string' || !/^\d+$/u.test(raw.trim())) {
    throw new Error(`Invalid integer for ${flag}: ${String(raw)}`)
  }
  const value = Number.parseInt(raw.trim(), 10)
  if (!Number.isSafeInteger(value) || value < minValue) {
    throw new Error(`Expected integer >= ${minValue} for ${flag}: ${String(raw)}`)
  }
  return value
}

function parseOptionalNumber(raw, flag) {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || !/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(raw.trim())) {
    throw new Error(`Invalid non-negative number for ${flag}: ${String(raw)}`)
  }
  const value = Number(raw.trim())
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid non-negative number for ${flag}: ${String(raw)}`)
  }
  return value
}

function parsePositiveNumber(raw, flag) {
  const value = parseOptionalNumber(raw, flag)
  if (value === null || value <= 0) {
    throw new Error(`Expected strictly positive number for ${flag}: ${String(raw)}`)
  }
  return value
}

export function parseCliArgs(argv) {
  const opts = {
    phase: 'full',
    baseUrl: 'http://127.0.0.1:18080',
    allowNonLoopback: false,
    authKeyFile: null,
    modelPath: DEFAULT_MODEL_PATH,
    iterations: 50,
    warmup: 5,
    extraTuples: 200,
    concurrency: 8,
    stateOut: null,
    stateIn: null,
    jsonOut: null,
    markdownOut: null,
    pinnedImage: 'unmeasured-local-http',
    hostArch: process.arch,
    emulated: false,
    migrateMs: null,
    coldStartMs: null,
    restartMs: null,
    idleRssMib: null,
    burstRssMib: null,
    sqliteDbBytes: null,
    sqliteWalBytes: null,
    sqliteShmBytes: null,
    memoryCapMib: DEFAULT_THRESHOLDS.memoryCapMib,
    cpuCapCores: DEFAULT_THRESHOLDS.cpuCapCores,
    p99ThresholdMs: DEFAULT_THRESHOLDS.checkP99TargetMs,
    sqliteFootprintTargetMib: DEFAULT_THRESHOLDS.sqliteFootprintTargetMib,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const v = argv[i + 1]
      if (v === undefined) throw new Error(`Missing value for ${arg}`)
      i += 1
      return v
    }
    if (arg === '--phase') opts.phase = next()
    else if (arg === '--base-url') opts.baseUrl = next()
    else if (arg === '--allow-non-loopback') opts.allowNonLoopback = true
    else if (arg === '--auth-key-file') opts.authKeyFile = next()
    else if (arg === '--model-path') opts.modelPath = resolve(next())
    else if (arg === '--iterations') opts.iterations = parseIntFlag(next(), arg, 1)
    else if (arg === '--warmup') opts.warmup = parseIntFlag(next(), arg, 0)
    else if (arg === '--extra-tuples') opts.extraTuples = parseIntFlag(next(), arg, 0)
    else if (arg === '--concurrency') opts.concurrency = parseIntFlag(next(), arg, 1)
    else if (arg === '--state-out') opts.stateOut = resolve(next())
    else if (arg === '--state-in') opts.stateIn = resolve(next())
    else if (arg === '--json-out') opts.jsonOut = resolve(next())
    else if (arg === '--markdown-out') opts.markdownOut = resolve(next())
    else if (arg === '--pinned-image') opts.pinnedImage = next()
    else if (arg === '--host-arch') opts.hostArch = next()
    else if (arg === '--emulated') opts.emulated = true
    else if (arg === '--migrate-ms') opts.migrateMs = parseOptionalNumber(next(), arg)
    else if (arg === '--cold-start-ms') opts.coldStartMs = parseOptionalNumber(next(), arg)
    else if (arg === '--restart-ms') opts.restartMs = parseOptionalNumber(next(), arg)
    else if (arg === '--idle-rss-mib') opts.idleRssMib = parseOptionalNumber(next(), arg)
    else if (arg === '--burst-rss-mib') opts.burstRssMib = parseOptionalNumber(next(), arg)
    else if (arg === '--sqlite-db-bytes') opts.sqliteDbBytes = parseOptionalNumber(next(), arg)
    else if (arg === '--sqlite-wal-bytes') opts.sqliteWalBytes = parseOptionalNumber(next(), arg)
    else if (arg === '--sqlite-shm-bytes') opts.sqliteShmBytes = parseOptionalNumber(next(), arg)
    else if (arg === '--memory-cap-mib') opts.memoryCapMib = parsePositiveNumber(next(), arg)
    else if (arg === '--cpu-cap-cores') opts.cpuCapCores = parsePositiveNumber(next(), arg)
    else if (arg === '--p99-threshold-ms') opts.p99ThresholdMs = parsePositiveNumber(next(), arg)
    else if (arg === '--sqlite-target-mib')
      opts.sqliteFootprintTargetMib = parsePositiveNumber(next(), arg)
    else if (arg === '--help' || arg === '-h') opts.help = true
    else throw new Error(`Unknown argument: ${arg}`)
  }

  if (!['full', 'benchmark', 'verify-restart'].includes(opts.phase)) {
    throw new Error(
      `Unsupported --phase "${opts.phase}" (expected full, benchmark, verify-restart)`,
    )
  }
  return opts
}

function writeOutputFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(
      'Usage: node benchmark.mjs --base-url http://127.0.0.1:18080 [--phase full|benchmark|verify-restart] [--auth-key-file FILE] [--iterations N] [--extra-tuples N] [--concurrency N] [--json-out FILE] [--markdown-out FILE]',
    )
    return
  }

  const baseUrl = assertLoopbackUrl(opts.baseUrl, opts.allowNonLoopback)
  const authKey = opts.authKeyFile ? readFileSync(opts.authKeyFile, 'utf8').trim() : null
  const client = new OpenFgaHttpClient(baseUrl, authKey)

  let benchmark
  let restartPersistence = null

  if (opts.phase === 'benchmark' || opts.phase === 'full') {
    benchmark = await runBenchmarkPhase(client, opts)
    if (opts.stateOut) {
      writeOutputFile(opts.stateOut, `${JSON.stringify({ benchmark }, null, 2)}\n`)
    }
    if (opts.phase === 'benchmark' && !opts.jsonOut && !opts.markdownOut) {
      console.log(JSON.stringify({ ok: true, phase: 'benchmark', store_id: benchmark.store_id }))
      return
    }
  } else {
    if (!opts.stateIn) {
      throw new Error('--phase verify-restart requires --state-in <file>')
    }
    const prior = JSON.parse(readFileSync(opts.stateIn, 'utf8'))
    benchmark = prior.benchmark
    restartPersistence = await runRestartVerificationPhase(client, benchmark)
  }

  const hasSqliteSizes =
    opts.sqliteDbBytes !== null || opts.sqliteWalBytes !== null || opts.sqliteShmBytes !== null
  const sqliteTotalBytes = hasSqliteSizes
    ? (opts.sqliteDbBytes ?? 0) + (opts.sqliteWalBytes ?? 0) + (opts.sqliteShmBytes ?? 0)
    : null
  const sqliteTotalMib =
    sqliteTotalBytes !== null ? Number((sqliteTotalBytes / (1024 * 1024)).toFixed(3)) : null

  const report = {
    schema_version: 1,
    generated_at_utc: new Date().toISOString(),
    environment: {
      pinned_image: opts.pinnedImage,
      host_arch: opts.hostArch,
      emulated: opts.emulated,
    },
    timing: {
      migrate_ms: opts.migrateMs,
      cold_start_ms: opts.coldStartMs,
      restart_ms: opts.restartMs,
    },
    resources: {
      container_cpu_limit: opts.cpuCapCores,
      container_memory_limit_mib: opts.memoryCapMib,
      idle_rss_mib: opts.idleRssMib,
      burst_rss_mib: opts.burstRssMib,
      sqlite_db_bytes: opts.sqliteDbBytes,
      sqlite_wal_bytes: opts.sqliteWalBytes,
      sqlite_shm_bytes: opts.sqliteShmBytes,
      sqlite_total_mib: sqliteTotalMib,
    },
    benchmark,
    restart_persistence: restartPersistence,
  }

  report.thresholds = evaluateThresholds(report, {
    memoryCapMib: opts.memoryCapMib,
    cpuCapCores: opts.cpuCapCores,
    checkP99TargetMs: opts.p99ThresholdMs,
    sqliteFootprintTargetMib: opts.sqliteFootprintTargetMib,
    maxConcurrentErrors: DEFAULT_THRESHOLDS.maxConcurrentErrors,
  })

  const jsonOutput = `${JSON.stringify(report, null, 2)}\n`
  const markdownOutput = renderMarkdownReport(report)

  if (opts.jsonOut) {
    writeOutputFile(opts.jsonOut, jsonOutput)
  }
  if (opts.markdownOut) {
    writeOutputFile(opts.markdownOut, markdownOutput)
  }
  if (!opts.jsonOut) {
    process.stdout.write(jsonOutput)
  }

  if (!report.thresholds.overall_passed) {
    process.exitCode = 1
  }
}

const isDirectExecution = (() => {
  if (process.argv[1] === undefined) return false
  try {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isDirectExecution) {
  main().catch((error) => {
    console.error(`benchmark error: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
