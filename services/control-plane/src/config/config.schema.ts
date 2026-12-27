import { LOG_LEVELS } from '@secure-home/logging'
import { z } from 'zod'

export const CONTROL_PLANE_ENV_PREFIX = 'CONTROL_PLANE_'

export const CONTROL_PLANE_ENVIRONMENTS = ['development', 'test', 'production'] as const

export type ControlPlaneEnvironment = (typeof CONTROL_PLANE_ENVIRONMENTS)[number]

export const CONTROL_PLANE_ENV_KEYS = [
  'CONTROL_PLANE_HOST',
  'CONTROL_PLANE_PORT',
  'CONTROL_PLANE_ENV',
  'CONTROL_PLANE_LOG_LEVEL',
  'CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS',
  'CONTROL_PLANE_SERVICE_NAME',
] as const

const ALLOWED_ENV_KEY_SET: ReadonlySet<string> = new Set(CONTROL_PLANE_ENV_KEYS)

function parseStrictInteger(
  raw: string,
  fieldName: string,
  min: number,
  max: number,
  ctx: z.RefinementCtx,
): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be an integer between ${String(min)} and ${String(max)}`,
    })
    return z.NEVER
  }
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    ctx.addIssue({
      code: 'custom',
      message: `${fieldName} must be an integer between ${String(min)} and ${String(max)}`,
    })
    return z.NEVER
  }
  return parsed
}

export const ControlPlaneConfigSchema = z
  .object({
    host: z
      .string()
      .trim()
      .min(1, 'CONTROL_PLANE_HOST must be a non-empty hostname or IP address')
      .default('127.0.0.1'),
    port: z.number().int().min(0).max(65535).default(3000),
    environment: z.enum(CONTROL_PLANE_ENVIRONMENTS).default('development'),
    logLevel: z.enum(LOG_LEVELS).default('info'),
    shutdownTimeoutMs: z.number().int().min(100).max(60000).default(10000),
    serviceName: z
      .string()
      .trim()
      .min(1, 'CONTROL_PLANE_SERVICE_NAME must be non-empty')
      .default('control-plane'),
  })
  .strict()

export type ControlPlaneConfig = Readonly<z.infer<typeof ControlPlaneConfigSchema>>

export interface ConfigurationIssue {
  readonly path: string
  readonly message: string
}

export class ConfigurationValidationError extends Error {
  public readonly issues: readonly ConfigurationIssue[]

  public constructor(issues: readonly ConfigurationIssue[]) {
    const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
    super(`Invalid control-plane configuration: ${summary}`)
    this.name = 'ConfigurationValidationError'
    this.issues = Object.freeze([...issues])
  }
}

const RawEnvSchema = z.object({
  CONTROL_PLANE_HOST: z
    .string()
    .trim()
    .min(1, 'CONTROL_PLANE_HOST must be a non-empty hostname or IP address')
    .optional(),
  CONTROL_PLANE_PORT: z
    .string()
    .transform((raw, ctx) => parseStrictInteger(raw, 'CONTROL_PLANE_PORT', 0, 65535, ctx))
    .optional(),
  CONTROL_PLANE_ENV: z.enum(CONTROL_PLANE_ENVIRONMENTS).optional(),
  CONTROL_PLANE_LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
  CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS: z
    .string()
    .transform((raw, ctx) =>
      parseStrictInteger(raw, 'CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS', 100, 60000, ctx),
    )
    .optional(),
  CONTROL_PLANE_SERVICE_NAME: z
    .string()
    .trim()
    .min(1, 'CONTROL_PLANE_SERVICE_NAME must be non-empty')
    .optional(),
})

/**
 * Validates runtime environment inputs against the strict CONTROL_PLANE_* schema.
 *
 * - Rejects unknown CONTROL_PLANE_* keys (preventing silent typos or
 *   accidental secret injection into the control-plane namespace).
 * - Never echoes raw environment values in thrown errors.
 * - Ignores unrelated ambient environment variables outside CONTROL_PLANE_*.
 */
export function parseControlPlaneConfig(
  env: Readonly<Record<string, string | undefined>>,
): ControlPlaneConfig {
  const unknownIssues: ConfigurationIssue[] = []
  const scopedInput: Record<string, string | undefined> = {}

  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(CONTROL_PLANE_ENV_PREFIX)) {
      continue
    }
    if (!ALLOWED_ENV_KEY_SET.has(key)) {
      unknownIssues.push({
        path: key,
        message:
          'unrecognized CONTROL_PLANE_* configuration variable (no secrets or live integrations are permitted in bootstrap config)',
      })
      continue
    }
    scopedInput[key] = value
  }

  const parsedEnv = RawEnvSchema.safeParse(scopedInput)
  const issues: ConfigurationIssue[] = [...unknownIssues]

  if (!parsedEnv.success) {
    for (const issue of parsedEnv.error.issues) {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'config'
      issues.push({
        path,
        message: issue.message,
      })
    }
  }

  if (issues.length > 0 || !parsedEnv.success) {
    throw new ConfigurationValidationError(issues)
  }

  const normalized = ControlPlaneConfigSchema.parse({
    ...(parsedEnv.data.CONTROL_PLANE_HOST !== undefined
      ? { host: parsedEnv.data.CONTROL_PLANE_HOST }
      : {}),
    ...(parsedEnv.data.CONTROL_PLANE_PORT !== undefined
      ? { port: parsedEnv.data.CONTROL_PLANE_PORT }
      : {}),
    ...(parsedEnv.data.CONTROL_PLANE_ENV !== undefined
      ? { environment: parsedEnv.data.CONTROL_PLANE_ENV }
      : {}),
    ...(parsedEnv.data.CONTROL_PLANE_LOG_LEVEL !== undefined
      ? { logLevel: parsedEnv.data.CONTROL_PLANE_LOG_LEVEL }
      : {}),
    ...(parsedEnv.data.CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS !== undefined
      ? { shutdownTimeoutMs: parsedEnv.data.CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS }
      : {}),
    ...(parsedEnv.data.CONTROL_PLANE_SERVICE_NAME !== undefined
      ? { serviceName: parsedEnv.data.CONTROL_PLANE_SERVICE_NAME }
      : {}),
  })

  return Object.freeze(normalized)
}
