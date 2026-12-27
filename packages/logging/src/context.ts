import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Correlation and identity metadata propagated across async boundaries without
 * threading it manually through function signatures (ADR-0012 §14).
 */
export interface RequestContext {
  readonly requestId: string
  readonly correlationId: string
  readonly causationId?: string
  readonly principalSub?: string
  readonly actor?: string
}

export interface RequestContextStore {
  run<T>(context: RequestContext, fn: () => T): T
  get(): RequestContext | undefined
}

export function createRequestContextStore(): RequestContextStore {
  const storage = new AsyncLocalStorage<RequestContext>()
  return {
    run<T>(context: RequestContext, fn: () => T): T {
      return storage.run(context, fn)
    },
    get(): RequestContext | undefined {
      return storage.getStore()
    },
  }
}
