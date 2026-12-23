/**
 * Detection of a takeover: the moment when the brain stops being the first
 * thing the model reads.
 *
 * The brain travels on two channels, and the harness can take either of them
 * away:
 *
 * - the prompt section — dropped the moment a preset's persona is marked
 *   `complete`, because a complete section replaces every other section;
 * - the required runtime context — dropped when the session stops carrying a
 *   runtime context altogether.
 *
 * A brain that silently stops arriving is worse than no brain at all: the
 * session looks healthy, the agent has forgotten who it is, and nothing in
 * the transcript says so. This module therefore watches what the session
 * actually commits to the model. The `system/message` event is the
 * authoritative record of the prompt the provider received — the assembly
 * waterfall is not, because a complete section is restored after it runs.
 */
import type { Context } from '@deepseek-ai/cordis'
// Loads the `session/event` declaration of the session service.
import type {} from '@deepseek-ai/dsh-session'
import type { BrainStore } from './store'

/**
 * The name of this plugin's contribution to the runtime context.
 *
 * The snapshot keeps the name of every contribution, so the channel can be
 * checked by name instead of by guessing from prose.
 */
export const BRAIN_CONTEXT_NAME = 'dsh-agent-brain:brain'

/** What the watcher knows about the two channels. */
export interface ChannelState {
  /** Whether the committed system prompt still carries the brain. */
  section: boolean | undefined
  /** Whether the committed runtime-context snapshot still carries the brain. */
  context: boolean | undefined
}

/** The watcher and the state it keeps. */
export interface ChannelWatcher {
  /** The state as of now. `undefined` means "not observed yet". */
  readonly state: ChannelState
  /** Stop watching. */
  dispose(): void
}

/** What the watcher needs to know. */
export interface ChannelWatcherOptions {
  /** The session to watch. */
  sessionId: string
  /** The brain the session carries. */
  brainId: string
  /** The marker that identifies the brain inside a rendered prompt. */
  marker: string
  /** The name of this plugin's contribution to the runtime context. */
  contextName: string
  /**
   * Called whenever the liveness of the two channels changes.
   *
   * The ledger says what happened; this says what is true right now. The host
   * keeps both: the panel needs to answer "is this session's brain actually
   * reaching the model?" without replaying the whole ledger.
   */
  onChange?: (state: ChannelState) => void
}

/**
 * Why the brain is not reaching the model, when it is not.
 *
 * The reasons are stable strings so the panel can translate them and the host
 * can store them next to a session.
 *
 * @param state - what the watcher knows about the two channels.
 * @returns the reason, or `undefined` when nothing is known to be wrong.
 */
export function describeChannelState(
  state: ChannelState,
): 'takeover' | 'context-lost' | undefined {
  if (state.section === false) return 'takeover'
  if (state.context === false) return 'context-lost'
  return undefined
}

/**
 * The runtime-context source of a user message.
 *
 * The source map is merge-extensible and the runtime-context entry is
 * declared by the agent loop, which this plugin does not depend on. The shape
 * is therefore read defensively instead of imported.
 */
interface RuntimeContextSource {
  kind?: string
  form?: string
  sections?: readonly { name?: string }[]
}

/**
 * Watch the two channels of one session.
 *
 * The watcher writes to the ledger, because the ledger is where a human looks
 * when a session starts behaving strangely: a takeover there is a fact, not a
 * warning that scrolls away.
 */
export function installChannelWatcher(
  ctx: Context,
  store: BrainStore,
  options: ChannelWatcherOptions,
): ChannelWatcher {
  const state: ChannelState = { section: undefined, context: undefined }
  /** Whether a loss has already been reported for each channel. */
  const lost = { section: false, context: false }

  const report = (kind: string, detail: Record<string, unknown>): void => {
    try {
      store.appendAudit({
        kind,
        brainId: options.brainId,
        sessionId: options.sessionId,
        actor: 'system',
        detail: JSON.stringify(detail),
      })
      ctx.logger?.warn?.(`dsh-agent-brain: ${kind} — ${JSON.stringify(detail)}`)
    } catch {
      // A ledger that refuses an entry must not take the session down.
    }
  }

  const dispose = ctx.on('session/event', (session, event) => {
    if (String(session.id) !== options.sessionId) return

    if (event.type === 'system/message') {
      // The prompt the provider actually received. If the marker is gone, the
      // brain is gone — whatever the assembly waterfall thought.
      const alive = messageText(event.data.message).includes(options.marker)
      if (alive === state.section) return
      state.section = alive
      options.onChange?.(state)
      if (!alive) {
        if (lost.section) return
        lost.section = true
        report('inject.takeover', {
          channel: 'section',
          context: state.context ?? null,
          hint: 'a complete prompt section replaced every other section',
        })
      } else if (lost.section) {
        lost.section = false
        report('inject.restored', { channel: 'section' })
      }
      return
    }

    if (event.type === 'user/message') {
      const source = event.data.source as unknown as RuntimeContextSource | undefined
      if (source?.kind !== 'runtime-context' || source.form !== 'snapshot') return
      const sections = Array.isArray(source.sections) ? source.sections : []
      const alive = sections.some(entry => entry?.name === options.contextName)
      if (alive === state.context) return
      state.context = alive
      options.onChange?.(state)
      if (!alive) {
        if (lost.context) return
        lost.context = true
        report('inject.lost', { channel: 'context', section: state.section ?? null })
      } else if (lost.context) {
        lost.context = false
        report('inject.restored', { channel: 'context' })
      }
    }
  })

  return {
    state,
    dispose: () => {
      try {
        dispose()
      } catch {
        // The agent's context is already gone; nothing left to release.
      }
    },
  }
}

/**
 * The text of a message, concatenated.
 *
 * Only text blocks count: a tool call or a reasoning block says nothing about
 * the prompt the model was given.
 */
function messageText(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const record = block as { type?: unknown; text?: unknown }
    if (record.type === 'text' && typeof record.text === 'string') text += record.text
  }
  return text
}
