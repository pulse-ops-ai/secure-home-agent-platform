/**
 * Typed response warning builders prohibiting silent degradation or staleness
 * (ADR-0009, ADR-0012 §14).
 */
import {
  ResponseWarning,
  type PlatformResourceIdT,
  type ResponseWarningT,
  type WarningCodeT,
} from '@secure-home/contracts'

export interface CreateWarningInput {
  readonly code: WarningCodeT
  readonly message: string
  readonly resourceId?: PlatformResourceIdT
  readonly dependency?: string
}

export const createWarning = (input: CreateWarningInput): ResponseWarningT =>
  ResponseWarning.parse({
    code: input.code,
    message: input.message,
    ...(input.resourceId !== undefined ? { resource_id: input.resourceId } : {}),
    ...(input.dependency !== undefined ? { dependency: input.dependency } : {}),
  })

export const staleFreshnessWarning = (
  message: string,
  resourceId?: PlatformResourceIdT,
): ResponseWarningT =>
  createWarning({
    code: 'freshness.stale',
    message,
    ...(resourceId !== undefined ? { resourceId } : {}),
  })

export const unavailableStateWarning = (
  dependency: string,
  message: string,
  resourceId?: PlatformResourceIdT,
): ResponseWarningT =>
  createWarning({
    code: 'state.unavailable',
    message,
    dependency,
    ...(resourceId !== undefined ? { resourceId } : {}),
  })

export const unknownStateWarning = (
  message: string,
  resourceId?: PlatformResourceIdT,
): ResponseWarningT =>
  createWarning({
    code: 'state.unknown',
    message,
    ...(resourceId !== undefined ? { resourceId } : {}),
  })

export const ambiguousStateWarning = (
  message: string,
  resourceId?: PlatformResourceIdT,
): ResponseWarningT =>
  createWarning({
    code: 'state.ambiguous',
    message,
    ...(resourceId !== undefined ? { resourceId } : {}),
  })

export const degradedModeActiveWarning = (dependency: string, message: string): ResponseWarningT =>
  createWarning({
    code: 'degraded.mode_active',
    message,
    dependency,
  })
