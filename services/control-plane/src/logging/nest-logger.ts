import { type LoggerService } from '@nestjs/common'
import { type StructuredLogger } from '@secure-home/logging'

function formatMessage(message: unknown): string {
  if (typeof message === 'string') {
    return message
  }
  if (message instanceof Error) {
    return message.message
  }
  try {
    return JSON.stringify(message)
  } catch {
    return String(message)
  }
}

function extractNestContext(optionalParams: readonly unknown[]): Record<string, unknown> {
  const meta: Record<string, unknown> = {}
  const last = optionalParams.at(-1)
  if (typeof last === 'string' && last.length > 0) {
    meta['nestContext'] = last
  }
  if (optionalParams.length > 1) {
    const first = optionalParams[0]
    if (typeof first === 'string' && first !== last) {
      meta['detail'] = first
    } else if (first instanceof Error) {
      meta['error'] = first
    }
  }
  return meta
}

/**
 * Adapts `@secure-home/logging` to NestJS's `LoggerService` so framework
 * lifecycle events emit through the same structured Winston JSON logger.
 */
export class NestStructuredLogger implements LoggerService {
  private readonly logger: StructuredLogger

  public constructor(logger: StructuredLogger) {
    this.logger = logger
  }

  public log(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.info(formatMessage(message), extractNestContext(optionalParams))
  }

  public error(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.error(formatMessage(message), extractNestContext(optionalParams))
  }

  public warn(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.warn(formatMessage(message), extractNestContext(optionalParams))
  }

  public debug(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.debug(formatMessage(message), extractNestContext(optionalParams))
  }

  public verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.debug(formatMessage(message), extractNestContext(optionalParams))
  }

  public fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.error(formatMessage(message), {
      ...extractNestContext(optionalParams),
      severity: 'fatal',
    })
  }
}
