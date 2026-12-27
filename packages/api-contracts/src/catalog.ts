/**
 * Governed operation catalog and explicit MCP allowlist surface
 * (ADR-0012 §10/§11, docs/architecture/api-contract-model.md).
 */
import type { ResourceSensitivityT } from '@secure-home/contracts'
import {
  describeProjectionMetadata,
  type ProjectionResourceMetadata,
} from '@secure-home/query-model'
import {
  normalizePathTemplate,
  validateOperationContractInput,
  type AnyOperationContract,
  type ConfirmationPosture,
  type HttpMethod,
  type IdempotencyClass,
  type OperationAuditSpec,
  type OperationDegradedModeSpec,
  type OperationMcpSpec,
  type SideEffectClass,
} from './operation.js'

export class OperationCatalogError extends Error {
  public readonly violations: readonly string[]

  public constructor(violations: readonly string[]) {
    super(`Invalid operation catalog: ${violations.join('; ')}`)
    this.name = 'OperationCatalogError'
    this.violations = violations
  }
}

export interface OperationMetadataView {
  readonly operationId: string
  readonly method: HttpMethod
  readonly path: string
  readonly summary: string
  readonly description: string
  readonly capability: string
  readonly sensitivity: ResourceSensitivityT
  readonly sideEffect: SideEffectClass
  readonly confirmation: ConfirmationPosture
  readonly idempotency: IdempotencyClass
  readonly audit: OperationAuditSpec
  readonly degradedMode: OperationDegradedModeSpec
  readonly mcp: OperationMcpSpec
  readonly queryCapabilities?: ProjectionResourceMetadata
}

export interface CatalogOverview {
  readonly operationCount: number
  readonly mcpEligibleCount: number
  readonly operations: readonly {
    readonly operationId: string
    readonly method: HttpMethod
    readonly path: string
    readonly sensitivity: ResourceSensitivityT
    readonly sideEffect: SideEffectClass
    readonly mcpEligible: boolean
  }[]
}

export interface OperationCatalog {
  readonly operations: readonly AnyOperationContract[]
  readonly byId: ReadonlyMap<string, AnyOperationContract>
  readonly mcpAllowlist: readonly AnyOperationContract[]
  readonly getOperationMetadata: (operationId: string) => OperationMetadataView | undefined
  readonly getCatalogOverview: () => CatalogOverview
}

export const defineOperationCatalog = (
  operations: readonly AnyOperationContract[],
): OperationCatalog => {
  const violations: string[] = []
  const byId = new Map<string, AnyOperationContract>()
  const routeSignatures = new Map<string, string>()

  for (const op of operations) {
    // Re-validate every operation contract so hand-constructed objects cannot bypass defineOperation.
    const opViolations = validateOperationContractInput(op)
    for (const v of opViolations) {
      violations.push(`${op.operationId}: ${v}`)
    }

    if (byId.has(op.operationId)) {
      violations.push(`duplicate operationId "${op.operationId}"`)
    } else {
      byId.set(op.operationId, op)
    }

    const signature = `${op.method} ${normalizePathTemplate(op.path)}`
    const existing = routeSignatures.get(signature)
    if (existing !== undefined) {
      violations.push(
        `route collision "${signature}" between "${existing}" and "${op.operationId}"`,
      )
    } else {
      routeSignatures.set(signature, op.operationId)
    }
  }

  if (violations.length > 0) {
    throw new OperationCatalogError(violations)
  }

  const frozenOps = Object.freeze([...operations])
  const mcpAllowlist = Object.freeze(frozenOps.filter((op) => op.mcp.eligible))

  const getOperationMetadata = (operationId: string): OperationMetadataView | undefined => {
    const op = byId.get(operationId)
    if (!op) return undefined
    return Object.freeze({
      operationId: op.operationId,
      method: op.method,
      path: op.path,
      summary: op.summary,
      description: op.description,
      capability: op.capability,
      sensitivity: op.sensitivity,
      sideEffect: op.sideEffect,
      confirmation: op.confirmation,
      idempotency: op.idempotency,
      audit: op.audit,
      degradedMode: op.degradedMode,
      mcp: op.mcp,
      ...(op.projection !== undefined
        ? { queryCapabilities: describeProjectionMetadata(op.projection) }
        : {}),
    })
  }

  const getCatalogOverview = (): CatalogOverview =>
    Object.freeze({
      operationCount: frozenOps.length,
      mcpEligibleCount: mcpAllowlist.length,
      operations: Object.freeze(
        frozenOps.map((op) =>
          Object.freeze({
            operationId: op.operationId,
            method: op.method,
            path: op.path,
            sensitivity: op.sensitivity,
            sideEffect: op.sideEffect,
            mcpEligible: op.mcp.eligible,
          }),
        ),
      ),
    })

  return Object.freeze({
    operations: frozenOps,
    byId,
    mcpAllowlist,
    getOperationMetadata,
    getCatalogOverview,
  })
}
