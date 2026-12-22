/**
 * When the brain dreams.
 *
 * Two triggers, and both of them belong to the host rather than to the model:
 * the model is never asked to decide that it is time to forget.
 *
 * 1. **The night.** Every night at a fixed hour the brain dreams. The hour is
 *    the user's, not the plugin's — a brain that dreams at three in the
 *    afternoon is a brain that dreams while somebody is working.
 * 2. **The compaction.** When a session bound to a brain compacts its
 *    context, the conversation got long. A long conversation is exactly when
 *    there is something to consolidate, so the brain of that session dreams
 *    too.
 *
 * Both triggers run the same deterministic pass as the panel button: the pass
 * forgets what has stopped being useful and only *proposes* everything else.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { WireDreamResult } from '../../shared/protocol'
import type { BrainLibrary } from '../library'
import type { BrainStore } from '../store'

/** The timer service of the harness, when it is mounted. */
interface TimerService {
  timeout?: (callback: () => void, delay: number) => () => void
}

/** The options of the triggers. */
export interface DreamTriggerOptions {
  /**
   * The hour of the night the brain dreams, in the host's local time.
   *
   * Default 3.
   */
  hour?: number
  /** Turn the nightly dream off. Default: on. */
  nightly?: boolean
  /** Dream when a bound session compacts its context. Default: on. */
  onCompaction?: boolean
  /**
   * The shortest time between two dreams of the same brain.
   *
   * A compaction is a common event; without a floor, one long conversation
   * could start a dozen dreams. Default 60 minutes.
   */
  minIntervalMinutes?: number
  /** Logger for the dreams that ran. */
  logger?: { info?: (message: string) => void; warn?: (message: string) => void }
}

/** The triggers of one plugin instance. */
export interface DreamTrigger {
  /** Dream over one brain right now. */
  dream(brainId: string): Promise<WireDreamResult | undefined>
  /** Dream over every brain right now. */
  dreamAll(): Promise<WireDreamResult[]>
  /** When the next nightly dream is due, as a timestamp. */
  nextNight(): number | undefined
  /**
   * Wait for the dream that is running right now.
   *
   * The night is not a moment that waits, so a test — or an observer — can ask
   * when the dust has settled.
   */
  pending(): Promise<void>
  /** Stop the triggers. */
  dispose(): void
}

/** Default hour of the night. */
export const DEFAULT_DREAM_HOUR = 3

/**
 * The milliseconds until the next given hour of the day.
 *
 * The next occurrence is always in the future, so arming a timer with this
 * and re-arming it after every run cannot drift and cannot fire twice in one
 * night.
 */
export function msUntilNextHour(hour: number, from: Date = new Date()): number {
  const target = new Date(from)
  target.setHours(hour, 0, 0, 0)
  if (target.getTime() <= from.getTime()) target.setDate(target.getDate() + 1)
  return target.getTime() - from.getTime()
}

/**
 * Schedule a callback.
 *
 * The harness' own timer service is used when it is mounted, because it is
 * disposed together with the plugin. When it is not, a plain timer is used —
 * it is unreferenced, so it never keeps the host alive on its own.
 */
function schedule(ctx: Context, delay: number, callback: () => void): () => void {
  try {
    const timer = ctx.get?.('timer') as TimerService | undefined
    if (timer?.timeout) {
      const disposer = timer.timeout(callback, delay)
      return typeof disposer === 'function' ? disposer : () => {}
    }
  } catch {
    // The timer service is optional; the fallback below does the same work.
  }
  const handle = setTimeout(callback, delay)
  handle.unref?.()
  return () => clearTimeout(handle)
}

/**
 * Register the dream triggers.
 */
export function registerDreamTriggers(
  ctx: Context,
  library: BrainLibrary,
  store: BrainStore,
  options: DreamTriggerOptions = {},
): DreamTrigger {
  const hour = options.hour ?? DEFAULT_DREAM_HOUR
  const nightly = options.nightly !== false
  const onCompaction = options.onCompaction !== false
  const minInterval = (options.minIntervalMinutes ?? 60) * 60_000

  /** When each brain was last dreamed, so one conversation cannot spam it. */
  const lastDream = new Map<string, number>()

  /** The timer of the next night, if one is armed. */
  let nightlyTimer: (() => void) | undefined
  let nextNightAt: number | undefined
  let disposed = false

  /** The dream that is running right now, if any. */
  let running: Promise<void> = Promise.resolve()

  /**
   * Remember a dream in flight, so that anyone who asks can wait for it.
   *
   * The promise is kept in a settled shape: a dream that fails is a note, not
   * a crash, and the waiting must not throw.
   */
  const track = (work: Promise<unknown>): void => {
    running = work.then(
      () => undefined,
      () => undefined,
    )
  }

  const log = options.logger

  /**
   * Dream over one brain, unless it was dreamed too recently.
   *
   * The dream may ask a model what the rules cannot see, so it is a promise:
   * the caller waits for the answer, and a failure is a note rather than a
   * broken dream.
   */
  const dream = async (brainId: string, force = false): Promise<WireDreamResult | undefined> => {
    if (disposed) return undefined
    const now = Date.now()
    const previous = lastDream.get(brainId)
    if (!force && previous !== undefined && now - previous < minInterval) return undefined
    try {
      const result = await library.dream(brainId)
      lastDream.set(brainId, now)
      log?.info?.(
        `dsh-agent-brain: dreamed over ${brainId} — ${result.demotions.length} forgotten, ` +
          `${result.amendments.length} proposed`,
      )
      for (const note of result.notes) log?.info?.(`dsh-agent-brain: ${note}`)
      return result
    } catch (error) {
      log?.warn?.(`dsh-agent-brain: a dream over ${brainId} failed: ${(error as Error)?.message ?? String(error)}`)
      return undefined
    }
  }

  /**
   * Arm the next night.
   */
  const armNightly = (): void => {
    if (disposed || !nightly) return
    const delay = msUntilNextHour(hour)
    nextNightAt = Date.now() + delay
    nightlyTimer = schedule(ctx, delay, () => {
      nightlyTimer = undefined
      if (disposed) return
      // The night is not a moment that waits: every brain is dreamed over,
      // one after the other, and the next night is armed straight away.
      track(
        (async () => {
          try {
            for (const brain of library.listBrains()) await dream(brain.id)
          } catch (error) {
            log?.warn?.(`dsh-agent-brain: the nightly dream failed: ${(error as Error)?.message ?? String(error)}`)
          }
          armNightly()
        })(),
      )
    })
  }

  if (nightly) armNightly()

  /**
   * The compaction trigger.
   *
   * The event is a log event of the session, so it is delivered through the
   * session relay; the binding says which brain the session belongs to.
   */
  const onSessionEvent = (session: { id: string }, event: { type?: string }): void => {
    if (!onCompaction) return
    if (event?.type !== 'compaction/summary') return
    try {
      const binding = store.getBinding(session.id)
      if (!binding) return
      // The dream is a few git commands and maybe one model call; it must not
      // hold up the session that is being compacted.
      setImmediate(() => {
        track(dream(binding.brainId))
      })
    } catch (error) {
      log?.warn?.(`dsh-agent-brain: the compaction trigger failed: ${(error as Error)?.message ?? String(error)}`)
    }
  }

  // The listener is owned by the fiber of the plugin, so it disappears with
  // the plugin; the disposer is kept anyway, so a trigger that is disposed
  // early stops listening at once.
  const disposeListener = ctx.on('session/event', onSessionEvent as never) as unknown as
    | (() => void)
    | undefined

  return {
    dream: (brainId: string) => dream(brainId, true),
    dreamAll: async () => {
      const results: WireDreamResult[] = []
      for (const brain of library.listBrains()) {
        const result = await dream(brain.id, true)
        if (result) results.push(result)
      }
      return results
    },
    nextNight: () => nextNightAt,
    pending: () => running,
    dispose: () => {
      disposed = true
      try {
        if (typeof disposeListener === 'function') disposeListener()
      } catch {
        // The context is already tearing down.
      }
      try {
        nightlyTimer?.()
      } catch {
        // The timer is already gone.
      }
      nightlyTimer = undefined
      nextNightAt = undefined
    },
  }
}
