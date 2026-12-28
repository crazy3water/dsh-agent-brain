/**
 * Host IPC bridge.
 *
 * The browser half never touches the SQLite file and never touches a brain
 * directory: it talks to these exact Fetch routes under `/api/dsh-agent-brain/*`,
 * which the Connection service mounts on the shared `/api` channel.
 */
import type { Context } from '@deepseek-ai/cordis'
// Loads the `ctx.connection` declaration of the host connection service.
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { API_BASE } from '../shared/protocol'
import { BrainAssetError } from './brains'
import { CardError } from './card-error'
import type { BrainLibrary } from './library'

/** A route handler that receives the decoded JSON body. */
type RouteHandler<TBody = unknown> = (
  body: TBody,
  request: Request,
) => Promise<unknown> | unknown

/** Error carrying an HTTP status and a stable machine code. */
class RouteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'RouteError'
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function okEnvelope(value: unknown): Response {
  return jsonResponse({ ok: true, value })
}

function errorEnvelope(error: unknown): Response {
  if (error instanceof RouteError) {
    return jsonResponse(
      { ok: false, error: { code: error.code, message: error.message } },
      error.status,
    )
  }
  if (error instanceof BrainAssetError) {
    const status =
      error.code === 'brain/not-found'
        ? 404
        : error.code === 'brain/already-bound'
          ? 409
          : 400
    return jsonResponse(
      { ok: false, error: { code: error.code, message: error.message } },
      status,
    )
  }
  if (error instanceof CardError) {
    return jsonResponse(
      { ok: false, error: { code: error.code, message: error.message } },
      400,
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  return jsonResponse(
    { ok: false, error: { code: 'dsh-agent-brain/internal', message } },
    500,
  )
}

/**
 * Read and validate the JSON body of a request.
 */
async function readBody<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T
  } catch {
    throw new RouteError(400, 'dsh-agent-brain/bad-json', 'request body is not valid JSON')
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new RouteError(400, 'dsh-agent-brain/bad-request', `${field} must be a non-empty string`)
  }
  return value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/**
 * Register one exact Fetch route under the plugin's API prefix.
 */
function registerRoute(
  ctx: Context,
  name: string,
  route: string,
  handler: RouteHandler,
): void {
  ctx.effect(() => {
    const connection = ctx.connection as HostConnectionHandle
    const dispose = connection.fetch.register({
      path: `${API_BASE}/${route}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        try {
          const body = await readBody<unknown>(request)
          const value = await handler(body, request)
          return okEnvelope(value)
        } catch (error) {
          return errorEnvelope(error)
        }
      },
    })
    // The route is registered on the *connection service's* context, so it
    // outlives this effect unless the disposer is called.
    return () => dispose()
  }, `dsh-agent-brain: ${name}`)
}

/**
 * Install every IPC route for the brain.
 */
export function registerIpcRoutes(
  ctx: Context,
  library: BrainLibrary,
  hooks: {
    /**
     * Called after a session was bound to a brain.
     *
     * The session's agent usually exists already, so the injection has to be
     * installed right away — otherwise the brain would only arrive with the
     * next session.
     */
    onSessionBound: (sessionId: string) => void
  },
): void {
  registerRoute(ctx, 'state', 'state', () => {
    const stats = library.stats()
    return {
      enabled: true,
      brains: stats.brains,
      bindings: stats.bindings,
      audit: stats.audit,
      ledgerPath: library.ledgerLocation(),
      ledgerDir: library.ledgerExportLocation(),
    }
  })

  registerRoute(ctx, 'list-brains', 'list-brains', () => ({
    brains: library.listBrains(),
  }))

  registerRoute(ctx, 'create-brain', 'create-brain', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brain = library.createBrain({
      name: requireString(input.name, 'name'),
      description: optionalString(input.description) ?? '',
    })
    return { brain }
  })

  registerRoute(ctx, 'get-brain', 'get-brain', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brain = library.getBrain(requireString(input.id, 'id'))
    if (!brain) {
      throw new RouteError(404, 'brain/not-found', `Brain ${String(input.id)} does not exist`)
    }
    return { brain }
  })

  registerRoute(ctx, 'update-brain-file', 'update-brain-file', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const content = typeof input.content === 'string' ? input.content : ''
    const brain = library.updateBrainFile(requireString(input.id, 'id'), content)
    return { brain }
  })

  registerRoute(ctx, 'bind-session', 'bind-session', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const sessionId = requireString(input.sessionId, 'sessionId')
    const brainId = requireString(input.brainId, 'brainId')
    const binding = library.bindSession(sessionId, brainId)
    hooks.onSessionBound(sessionId)
    return { binding }
  })

  registerRoute(ctx, 'unbind-session', 'unbind-session', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const removed = library.unbindSession(requireString(input.sessionId, 'sessionId'))
    return { removed }
  })

  registerRoute(ctx, 'session-binding', 'session-binding', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    return library.bindingOf(requireString(input.sessionId, 'sessionId'))
  })

  registerRoute(ctx, 'audit', 'audit', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    return library.auditPage({
      brainId: optionalString(input.brainId),
      sessionId: optionalString(input.sessionId),
      limit: typeof input.limit === 'number' ? input.limit : undefined,
    })
  })

  /**
   * Write the whole ledger out as files, one per month.
   *
   * The trail in the database grows forever and is not something a person can
   * read; this is the copy that is. The split by month is what keeps each
   * file a size a text editor is willing to open.
   */
  registerRoute(ctx, 'export-ledger', 'export-ledger', () => library.exportLedger())

  // A client-side event the user cannot see in the server console.
  registerRoute(ctx, 'client-log', 'client-log', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const where = optionalString(input.where) ?? 'client'
    const detail = optionalString(input.detail) ?? ''
    const level = optionalString(input.level) ?? 'warn'
    if (level === 'info') ctx.logger?.info?.(`dsh-agent-brain: ${where}: %s`, detail)
    else ctx.logger?.warn?.(`dsh-agent-brain: ${where}: %s`, detail)
    return { logged: true }
  })

  /* ------------------------------------------------------------------ *
   * The approval queue: proposals waiting for a human, and the memories
   * that came out of them.
   * ------------------------------------------------------------------ */

  registerRoute(ctx, 'list-proposals', 'list-proposals', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brainId = requireString(input.brainId, 'brainId')
    return { proposals: library.listProposals(brainId) }
  })

  registerRoute(ctx, 'list-cards', 'list-cards', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brainId = requireString(input.brainId, 'brainId')
    return { cards: library.listMemories(brainId) }
  })

  registerRoute(ctx, 'approve-proposal', 'approve-proposal', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brainId = requireString(input.brainId, 'brainId')
    const id = requireString(input.id, 'id')
    return { card: library.approveProposal(brainId, id) }
  })

  registerRoute(ctx, 'reject-proposal', 'reject-proposal', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brainId = requireString(input.brainId, 'brainId')
    const id = requireString(input.id, 'id')
    const reason = requireString(input.reason, 'reason')
    return { card: library.rejectProposal(brainId, id, reason) }
  })

  registerRoute(ctx, 'projection', 'projection', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brainId = requireString(input.brainId, 'brainId')
    return { text: library.projection(brainId) }
  })

  /* ------------------------------------------------------------------ *
   * Whether the brain is actually reaching the model.
   *
   * A binding is a promise; this route is the proof. The panel shows it
   * because a session whose brain silently stopped arriving is worse than a
   * session without one: it looks healthy and the agent has amnesia.
   * ------------------------------------------------------------------ */

  registerRoute(ctx, 'injection-status', 'injection-status', () => ({
    sessions: library.injectionStatus(),
  }))

  /* ------------------------------------------------------------------ *
   * Moving a brain between machines.
   *
   * A brain is a directory and the list of brains is a table, so the two
   * drift apart when a directory is copied somewhere. These routes are the
   * two halves of the fix: one asks what the disk holds that the table does
   * not, the other writes a brain down and reads it back.
   * ------------------------------------------------------------------ */

  registerRoute(ctx, 'scan-brains', 'scan-brains', () => library.scanBrains())

  registerRoute(ctx, 'adopt-brains', 'adopt-brains', () => library.adoptBrains())

  registerRoute(ctx, 'export-brain', 'export-brain', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const id = requireString(input.id, 'id')
    const target = optionalString(input.path)
    return library.exportBrain(id, target)
  })

  registerRoute(ctx, 'import-brain', 'import-brain', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const archiveBase64 = optionalString(input.archiveBase64)
    const path = optionalString(input.path)
    if (!archiveBase64 && !path) {
      throw new RouteError(
        400,
        'dsh-agent-brain/bad-request',
        'an import needs the path of an archive on this machine, or the archive itself',
      )
    }
    return library.importBrain({
      ...(path ? { path } : {}),
      ...(archiveBase64 ? { archiveBase64 } : {}),
      ...(optionalString(input.id) ? { id: String(input.id) } : {}),
      ...(input.overwrite === true ? { overwrite: true } : {}),
    })
  })

  /* ------------------------------------------------------------------ *
   * The dream: what the brain would forget, and what it would change.
   * ------------------------------------------------------------------ */

  registerRoute(ctx, 'dream-plan', 'dream-plan', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brainId = requireString(input.brainId, 'brainId')
    return library.dreamPlan(brainId)
  })

  registerRoute(ctx, 'dream', 'dream', (body) => {
    const input = (body ?? {}) as Record<string, unknown>
    const brainId = requireString(input.brainId, 'brainId')
    return library.dream(brainId)
  })
}
