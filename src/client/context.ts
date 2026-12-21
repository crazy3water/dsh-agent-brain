/**
 * The client context the panel and the dock share.
 *
 * The slot framework hands a component its own props, but the panel also
 * needs the session service (to create a session) and the workspace
 * navigation (to open it). Those services live on the plugin context, so the
 * plugin publishes them here once.
 */
import type { Context } from '@deepseek-ai/cordis'

let clientContext: Context | null = null

/** Publish the client context. */
export function setClientContext(ctx: Context): void {
  clientContext = ctx
}

/**
 * Read the client context.
 *
 * @throws when called before the plugin published its context.
 */
export function getClientContext(): Context {
  if (!clientContext) {
    throw new Error('dsh-agent-brain: the client context is not ready yet')
  }
  return clientContext
}

/**
 * Read one service out of a context, without ever throwing.
 *
 * Cordis refuses a direct property read for a service that is not injected
 * into the context, and the refusal is a thrown error. A component that reads
 * a service it does not strictly need must not be able to blank the pane it
 * lives in, so every optional service goes through here.
 *
 * @param ctx - the context to read from.
 * @param name - the service name.
 * @returns the service, or `undefined` when it is not reachable.
 */
export function serviceOf<T>(ctx: Context | null | undefined, name: string): T | undefined {
  if (!ctx) return undefined
  try {
    const direct = (ctx as unknown as Record<string, unknown>)[name]
    if (direct !== undefined && direct !== null) return direct as T
  } catch {
    // The service exists but is not injected here — fall through to `get`.
  }
  try {
    const found = ctx.get?.(name) as T | undefined
    return found ?? undefined
  } catch {
    return undefined
  }
}
