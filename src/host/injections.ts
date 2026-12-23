/**
 * The registry of the brains that are reaching the model right now.
 *
 * The audit ledger says what happened; this says what is true. The difference
 * is the whole point of the module: a session whose brain silently stopped
 * arriving looks healthy in every other way — the binding is right, the panel
 * is green, the model keeps answering — and the agent has forgotten who it is
 * without anything in the transcript saying so.
 *
 * So the host keeps a live picture of every injection it installed, and the
 * panel asks this picture rather than replaying the ledger.
 */
import type { ChannelState } from './takeover'
import { describeChannelState } from './takeover'

/**
 * Why a session is not carrying its brain.
 *
 * The strings are stable on purpose: they travel through the wire to the
 * panel, which translates them, and they end up in the ledger next to the
 * session they describe.
 */
export type InjectionReason =
  /** The brain could not be installed at all. */
  | 'install-failed'
  /** Another prompt section took the brain's place. */
  | 'takeover'
  /** The runtime-context channel stopped carrying the brain. */
  | 'context-lost'
  /** The session is not running, so nothing is being sent to a model. */
  | 'not-running'
  /** The brain never reached this session. */
  | 'never-installed'

/** One live injection. */
export interface InjectionRecord {
  /** The session the injection belongs to. */
  readonly sessionId: string
  /** The brain the session carries. */
  readonly brainId: string
  /** How many bytes of brain text the session carries. */
  readonly bytes: number
  /** When the injection was installed. */
  readonly injectedAt: number
  /** Whether the brain is reaching the model right now. */
  readonly healthy: boolean
  /** Why it is not, when it is not. */
  readonly reason?: InjectionReason
  /**
   * When the brain file last changed under this session.
   *
   * The head of the prompt keeps the text the session started with, so a
   * session that was running when its brain was edited carries an older copy
   * in the prompt — and a newer one in the runtime context. This is the time
   * of that change, so the panel can say which is which.
   */
  readonly updatedAt?: number
}

/** What the host learns when an injection goes in. */
export interface InjectionInfo {
  /** The session the injection belongs to. */
  sessionId: string
  /** The brain the session carries. */
  brainId: string
  /** How many bytes of brain text the session carries. */
  bytes: number
  /** When the injection was installed. */
  injectedAt: number
}

/**
 * The live injections of one host.
 *
 * The registry is deliberately small and in-memory: it describes the current
 * process, not the past. Everything that must outlive the process is written
 * to the ledger instead.
 */
export class InjectionRegistry {
  private readonly records = new Map<string, InjectionRecord>()

  /** An injection went in. */
  installed(info: InjectionInfo): void {
    this.records.set(info.sessionId, {
      sessionId: info.sessionId,
      brainId: info.brainId,
      bytes: info.bytes,
      injectedAt: info.injectedAt,
      healthy: true,
    })
  }

  /** An injection was released — the session ended, or the brain was let go. */
  released(sessionId: string): void {
    this.records.delete(sessionId)
  }

  /**
   * The brain file changed under a running session.
   *
   * The session keeps the text it started with in the prompt and receives the
   * new one through the runtime context; the panel should be able to say so.
   */
  updated(sessionId: string, updatedAt: number): void {
    const record = this.records.get(sessionId)
    if (!record) return
    this.records.set(sessionId, { ...record, updatedAt })
  }

  /**
   * The two channels of an injection changed.
   *
   * The watcher only reports a change when something actually changed, so a
   * healthy session stays healthy and a broken one keeps its reason.
   */
  observed(sessionId: string, state: ChannelState): void {
    const record = this.records.get(sessionId)
    if (!record) return
    const reason = describeChannelState(state)
    if (reason) {
      this.records.set(sessionId, { ...record, healthy: false, reason })
      return
    }
    const { reason: _previous, ...rest } = record
    this.records.set(sessionId, { ...rest, healthy: true })
  }

  /** One session's injection. */
  get(sessionId: string): InjectionRecord | undefined {
    return this.records.get(sessionId)
  }

  /** Every live injection. */
  list(): InjectionRecord[] {
    return [...this.records.values()]
  }

  /** How many injections are live. */
  get size(): number {
    return this.records.size
  }
}
