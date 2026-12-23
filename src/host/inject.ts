/**
 * The two ways the plugin reaches the model's context.
 *
 * 1. The injection: a session that is bound to a brain gets that brain's
 *    identity file added to its system prompt. It is forced — it does not
 *    depend on the user remembering to paste anything — and it is byte-stable
 *    within a session, so the prompt prefix the provider caches is not
 *    invalidated on every turn. The runtime-context copy of the same brain is
 *    the one part that follows the file: a brain the human edits mid-session
 *    reaches the model in the turn after the edit, without moving the head.
 *
 * 2. The guard: the model may read a brain, but it may not rewrite one. The
 *    brain is the human's side of the contract; a model that edits its own
 *    constitution is a model that can be talked into anything.
 *
 * The injection travels on two channels, because either of them can be taken
 * away by the harness: a prompt section, and a required runtime context. See
 * `takeover.ts` for the detection that watches both.
 */
import type { Context } from '@deepseek-ai/cordis'
// Loads the `ctx.tools` declaration of the tools service.
import type { ToolGuard } from '@deepseek-ai/dsh-tools'
import { isAbsolute, resolve } from 'node:path'
import { BRAIN_FILE_NAME, brainMarker, buildIndexBlock, buildInjectionBlock } from '../shared/protocol'
import { readBrainFile } from './brains'
import { projectionLines } from './cards'
import { LiveBrain } from './live-brain'
import type { BrainStore } from './store'
import { BRAIN_CONTEXT_NAME, installChannelWatcher } from './takeover'
import type { ChannelState, ChannelWatcher } from './takeover'

/** The tools that can change a file. */
const FILE_MUTATION_TOOLS = new Set(['write', 'edit', 'apply_patch'])

/** The name of the prompt section this plugin owns. */
export const BRAIN_SECTION_NAME = 'dsh-agent-brain:identity'

/**
 * What the host is told when an injection goes in or changes.
 *
 * The installer knows two things the ledger alone cannot answer right now:
 * whether this brain is reaching the model, and since when. Both are handed
 * over instead of being kept inside the installer, so the panel can answer
 * "is this session actually carrying its brain?" without guessing.
 */
export interface BrainInjectionHooks {
  /** Called once the brain is installed on the agent. */
  onInstalled?: (info: {
    /** The session the injection belongs to. */
    sessionId: string
    /** The brain the session carries. */
    brainId: string
    /** How many bytes of brain text the session carries. */
    bytes: number
    /** When the injection was installed. */
    injectedAt: number
  }) => void
  /** Called whenever the liveness of the two channels changes. */
  onChannelState?: (state: ChannelState) => void
  /** Called when the brain file changes under the running session. */
  onUpdated?: (info: {
    /** The session that carries the brain. */
    sessionId: string
    /** The brain the session carries. */
    brainId: string
    /** When the file was last modified. */
    changedAt: number
  }) => void
}

/**
 * The minimum an agent has to offer for the injection to be installed.
 *
 * The plugin does not import the agent type: a plugin installed in a profile
 * cannot resolve `@deepseek-ai/*` at runtime, so every such import has to be
 * type-only. The shape below is all the plugin actually uses.
 */
interface AgentLike {
  readonly id: string
  readonly session: { readonly id: string }
  readonly ctx: Context
}

/**
 * Install the brain injection on one agent.
 *
 * The brain file is read once, here, and the text is then frozen for the
 * system prompt: a session carries the brain it started with, and the prefix
 * the provider caches stays byte-identical from turn to turn.
 *
 * The runtime context is the other half of the story, and it is not frozen.
 * A human who edits the brain file in the middle of a session means it for
 * the rest of that session, so the tail carries the current version of the
 * file and announces it when it differs from the one the session started
 * with. The head keeps the old text — moving the head would cost the session
 * its cached prefix — and the update says plainly that it replaces it.
 *
 * @returns a disposer, or `undefined` when the session has no brain.
 */
export function installBrainInjection(
  ctx: Context,
  store: BrainStore,
  agent: AgentLike,
  hooks: BrainInjectionHooks = {},
): (() => void) | undefined {
  const sessionId = agent.session.id
  const binding = store.getBinding(sessionId)
  if (!binding) return undefined

  const brain = store.getBrain(binding.brainId)
  if (!brain) return undefined

  const content = readBrainFile(brain.root)
  if (!content.trim()) {
    // An empty brain injects nothing. The section would be dropped by the
    // prompt assembler anyway; skipping it keeps the audit honest.
    return undefined
  }

  const identity = buildInjectionBlock({ id: brain.id, name: brain.name }, content)
  // The memory index is the second half of the standing layer: the rules the
  // brain follows, and the list of what it already knows. The index is a
  // clue list, not the memories; the memories are fetched one at a time.
  const index = buildIndexBlock(projectionLines(brain.root).join('\n'))
  const text = index ? `${identity}\n${index}` : identity
  const bytes = Buffer.byteLength(text, 'utf8')
  const marker = brainMarker(brain.id)

  /**
   * The brain file, watched.
   *
   * The watcher is what makes a mid-session edit reach the model: it compares
   * the file with the version the session started with and hands the tail a
   * new text when they differ.
   */
  const live = new LiveBrain({
    root: brain.root,
    brain: { id: brain.id, name: brain.name },
    frozenContent: content,
    frozenText: text,
    onChange: change => {
      try {
        store.appendAudit({
          kind: 'inject.updated',
          brainId: brain.id,
          sessionId,
          actor: 'human',
          detail: JSON.stringify({
            state: change.state,
            bytes: change.bytes,
            changedAt: change.changedAt,
          }),
        })
      } catch {
        // A ledger that refuses an entry must not take the session down.
      }
      hooks.onUpdated?.({ sessionId, brainId: brain.id, changedAt: change.changedAt })
    },
  })

  let disposed = false
  let watcher: ChannelWatcher | undefined

  const fiber = agent.ctx.inject(['systemPrompt'], (scope) => {
    scope.systemPrompt.section({
      name: BRAIN_SECTION_NAME,
      // Right after the harness identity and before the deployment persona:
      // the brain says who the agent is, the persona says what role it plays.
      order: scope.systemPrompt.getSectionOrder('HARNESS_IDENTITY') + 10,
      // The text is a constant for the whole session. That is the point: two
      // turns produce the same prefix, and the provider's cache survives.
      text: () => text,
      // The brain file is user-written and may contain `{{...}}`. Strict
      // interpolation would throw on it.
      interpolate: false,
    })

    // The second channel: the same brain, as a required runtime context.
    //
    // A prompt section can be replaced by a complete persona, and a runtime
    // context can be suppressed; a *required* context survives the
    // suppression. The brain therefore travels twice, and the price of that
    // is known and accepted: the brain is paid for twice per turn.
    scope.systemPrompt.context({
      name: BRAIN_CONTEXT_NAME,
      // Before the working directory: the brain says who the agent is before
      // the harness says where it works.
      order: scope.systemPrompt.getContextOrder('WORKING_DIRECTORY') - 10,
      // Unlike the section, this text is read fresh on every turn. It is the
      // channel that tells the model its human owner just rewrote the brain.
      text: () => live.text(),
      interpolate: false,
      required: true,
    })

    // The watcher is installed here, not before: the channels exist from this
    // moment on, so every event it sees is a fact about a live brain.
    const created = installChannelWatcher(agent.ctx, store, {
      sessionId,
      brainId: brain.id,
      marker,
      contextName: BRAIN_CONTEXT_NAME,
      ...(hooks.onChannelState ? { onChange: hooks.onChannelState } : {}),
    })
    if (disposed) {
      created.dispose()
      return
    }
    watcher = created
  })

  store.appendAudit({
    kind: 'inject',
    brainId: brain.id,
    sessionId,
    actor: 'system',
    detail: JSON.stringify({
      bytes,
      file: BRAIN_FILE_NAME,
      channels: ['section', 'context'],
    }),
  })

  hooks.onInstalled?.({ sessionId, brainId: brain.id, bytes, injectedAt: Date.now() })

  ctx.logger?.info?.(
    `dsh-agent-brain: session ${sessionId} carries brain ${brain.id} (${bytes} bytes, two channels)`,
  )

  return () => {
    disposed = true
    watcher?.dispose()
    try {
      fiber.dispose()
    } catch {
      // Disposing an already-disposed fiber is not an error worth surfacing.
    }
  }
}

/**
 * Protect the brain assets from being rewritten by the model.
 *
 * The guard is a veto, not a permission: the first guard that answers wins,
 * and a guard can only refuse. It refuses the three file-mutation tools when
 * their target lands inside a brain directory.
 *
 * Known limit for this milestone: the `bash` tool is not guarded, so a model
 * that can run shell commands can still reach a brain directory through the
 * shell. That gap is closed in a later milestone by narrowing the sandbox,
 * not by pretending the guard covers it.
 */
export function registerBrainGuard(ctx: Context, store: BrainStore): () => void {
  const guard: ToolGuard = (execution) => {
    const tool = execution.name
    if (!tool || !FILE_MUTATION_TOOLS.has(tool)) return undefined

    const args = execution.arguments
    if (!args || typeof args !== 'object') return undefined
    const record = args as Record<string, unknown>
    const raw =
      typeof record.file_path === 'string'
        ? record.file_path
        : typeof record.path === 'string'
          ? record.path
          : undefined
    if (!raw) return undefined

    const cwd = resolveWorkingDirectory(ctx, execution.agent)
    const target = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)

    const brain = store.findBrainByPath(target)
    if (!brain) return undefined

    const sessionId = execution.agent?.session?.id ?? null
    store.appendAudit({
      kind: 'guard.block',
      brainId: brain.id,
      sessionId,
      actor: 'model',
      detail: JSON.stringify({ tool, path: target }),
    })

    return (
      `The brain assets are maintained by a human: the model may not rewrite ${target} ` +
      `(brain "${brain.name}"). Hand the change over to the user, who writes it in the ` +
      `brain panel or in ${BRAIN_FILE_NAME}.`
    )
  }
  return ctx.tools.guard(guard)
}

/**
 * The session's working directory, without waiting for the filesystem.
 *
 * The guard is synchronous, so the asynchronous `ensure` cannot be used. The
 * committed directory is enough: a relative path is resolved against it, and
 * a brain directory is always addressed absolutely.
 */
function resolveWorkingDirectory(
  ctx: Context,
  agent: { session?: unknown } | undefined,
): string {
  try {
    const service = ctx.get?.('workingDirectory') as
      | { get?: (session: unknown) => string | undefined }
      | undefined
    if (agent?.session && typeof service?.get === 'function') {
      const directory = service.get(agent.session)
      if (typeof directory === 'string' && directory) return directory
    }
  } catch {
    // The service is not reachable; the fallback below is good enough.
  }
  return process.cwd()
}
