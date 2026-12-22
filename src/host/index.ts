/**
 * Host half of the brain.
 *
 * It owns four things:
 *
 * 1. the SQLite library (brains, session bindings, audit trail);
 * 2. the brain asset directories under `~/.agents/brain/<id>/`;
 * 3. the IPC bridge the sidebar panel talks to;
 * 4. the injection and the guard — the two ways the plugin reaches the model.
 *
 * The host half imports nothing but Node builtins at runtime: a plugin that is
 * installed in a profile cannot resolve `@deepseek-ai/*` packages, so every
 * such import is a type-only import that the bundler erases.
 */
import type { Context } from '@deepseek-ai/cordis'
// Loads the `agent/created` and `agent/disposed` event declarations.
import type {} from '@deepseek-ai/dsh-agent'
import { openDatabase } from './db'
import { registerIpcRoutes } from './ipc'
import { installBrainInjection, registerBrainGuard } from './inject'
import { BrainLibrary } from './library'
import { databasePath, resolveAgentsHome } from './paths'
import { BrainStore } from './store'

/** Plugin identity inside the harness. */
export const name = 'dsh-agent-brain'

/**
 * Host services this plugin needs.
 *
 * `connection` mounts the IPC routes, `tools` owns the guard. The agent
 * registry and the working-directory service are read defensively instead:
 * they are looked up when they are needed, and the plugin still works without
 * them.
 */
export const inject = ['connection', 'tools']

/**
 * Configuration of the plugin.
 *
 * Every field is optional so the plugin works with an empty configuration.
 */
export interface Config {
  /** Override for `$DSH_HOME`; the database lives under `<home>/storages/brain`. */
  home?: string
  /** Override for the agents home; the brain directories live under `<home>/brain`. */
  agentsHome?: string
  /** Override for the SQLite file path. */
  databasePath?: string
  /**
   * Turn the plugin off without removing it.
   *
   * With `enabled: false` the plugin registers nothing at all: no routes, no
   * guard, no listeners, no database.
   */
  enabled?: boolean
}

/**
 * The minimum an agent has to offer for the injection to be installed.
 */
interface AgentLike {
  readonly id: string
  readonly session: { readonly id: string }
  readonly ctx: Context
}

/**
 * Log a warning without ever letting the logger take the plugin down.
 */
function warn(ctx: Context, message: string, detail?: string): void {
  try {
    if (detail === undefined) ctx.logger?.warn?.(`dsh-agent-brain: ${message}`)
    else ctx.logger?.warn?.(`dsh-agent-brain: ${message}`, detail)
  } catch {
    // A logger that throws is not worth a second failure.
  }
}

/**
 * Install the plugin.
 */
export async function apply(ctx: Context, config?: Config): Promise<void> {
  if (config?.enabled === false) {
    ctx.logger?.info?.('dsh-agent-brain: disabled by configuration')
    return
  }

  const path =
    typeof config?.databasePath === 'string' && config.databasePath.trim()
      ? config.databasePath
      : databasePath(config?.home)

  const database = openDatabase({
    path,
    logger: {
      warn: (message: string) => {
        ctx.logger?.warn?.(`dsh-agent-brain: ${message}`)
      },
    },
  })

  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, {
    root: resolveAgentsHome(config?.agentsHome),
    logger: {
      warn: (message: string) => {
        ctx.logger?.warn?.(`dsh-agent-brain: ${message}`)
      },
    },
  })

  /** The injection installed for each live agent. */
  const installed = new Map<string, () => void>()

  /**
   * Install the brain of a session on its agent, if it has one.
   */
  const installFor = (agent: AgentLike): void => {
    try {
      installed.get(agent.id)?.()
      installed.delete(agent.id)
      const dispose = installBrainInjection(ctx, store, agent)
      if (dispose) installed.set(agent.id, dispose)
    } catch (error) {
      warn(ctx, 'the brain could not be injected', (error as Error)?.message ?? String(error))
    }
  }

  /**
   * Install the brain on a session whose agent already exists.
   */
  const installForSession = (sessionId: string): void => {
    try {
      const agents = ctx.get?.('agents') as
        | { get?: (id: string) => AgentLike | undefined }
        | undefined
      const agent = agents?.get?.(sessionId)
      if (agent) installFor(agent)
    } catch (error) {
      warn(ctx, 'the brain could not be bound', (error as Error)?.message ?? String(error))
    }
  }

  ctx.effect(() => {
    try {
      registerIpcRoutes(ctx, library, { onSessionBound: installForSession })
      const disposeGuard = registerBrainGuard(ctx, store)

      ctx.on('agent/created', (payload) => {
        installFor(payload.agent as unknown as AgentLike)
        return undefined
      })

      ctx.on('agent/disposed', (payload) => {
        try {
          installed.get(payload.agent.id)?.()
          installed.delete(payload.agent.id)
        } catch (error) {
          warn(
            ctx,
            'an injection could not be released',
            (error as Error)?.message ?? String(error),
          )
        }
        return undefined
      })

      return () => {
        for (const dispose of installed.values()) {
          try {
            dispose()
          } catch {
            // Unloading is already tearing things down.
          }
        }
        installed.clear()
        disposeGuard()
      }
    } catch (error) {
      // A registration that failed must not leave the database open: the
      // effect never finishes, so its disposer is never installed.
      database.close()
      throw error
    }
  }, 'dsh-agent-brain: lifetime')

  ctx.logger?.info?.(
    `dsh-agent-brain: library ready at ${path} (schema v${database.version})`,
  )
}

export { BrainLibrary } from './library'
export { BrainStore } from './store'
export { openDatabase } from './db'
export { registerIpcRoutes } from './ipc'
export { installBrainInjection, registerBrainGuard, BRAIN_SECTION_NAME } from './inject'
export { installChannelWatcher, BRAIN_CONTEXT_NAME } from './takeover'
export type { ChannelState, ChannelWatcher, ChannelWatcherOptions } from './takeover'
export {
  brainTemplate,
  createBrainAssets,
  initBrainRepository,
  isGitRepository,
  makeBrainId,
  readBrainFile,
  writeBrainFile,
} from './brains'
export { databasePath, brainsRoot, resolveAgentsHome, resolveDshHome } from './paths'
export {
  API_BASE,
  BRAIN_FILE_MAX_BYTES,
  BRAIN_FILE_NAME,
  META_FILE_NAME,
  brainMarker,
  buildInjectionBlock,
} from '../shared/protocol'
export type {
  WireAuditEntry,
  WireBinding,
  WireBrain,
  WireBrainDetail,
} from '../shared/protocol'
