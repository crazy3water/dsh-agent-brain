/**
 * Where in the conversation a memory came from.
 *
 * The host keeps this, not the model. The model is asked for the *content* of
 * a memory and never for its coordinates: a model asked to cite itself would
 * cite itself generously, and a user asked to type a session id would type
 * nothing at all.
 *
 * The tracker listens to the session log and remembers two numbers per
 * session: the sequence of the last message the human sent, and the sequence
 * of the latest event. A memory that was proposed after that message is a
 * conclusion about what was said since then.
 */

/** The two coordinates of one session. */
export interface Coordinates {
  /** The sequence of the last message the human sent. */
  lastUserSeq: number
  /** The sequence of the latest event in the session. */
  seq: number
}

/** One event of the session log, as far as the tracker cares. */
export interface TrackedEvent {
  readonly type: string
  readonly seq: number
}

export class SessionCoordinates {
  private readonly sessions = new Map<string, Coordinates>()

  /**
   * Record one event of a session.
   */
  observe(sessionId: string, event: TrackedEvent): void {
    const entry = this.sessions.get(sessionId) ?? { lastUserSeq: 0, seq: 0 }
    if (event.type === 'user/message') entry.lastUserSeq = event.seq
    if (event.seq > entry.seq) entry.seq = event.seq
    this.sessions.set(sessionId, entry)
  }

  /**
   * The range of the conversation a memory of this session came from.
   *
   * A session the tracker never saw has no range; the memory is still written,
   * it just cannot point at anything.
   */
  range(sessionId: string): [number, number] {
    const entry = this.sessions.get(sessionId)
    if (!entry) return [0, 0]
    return [entry.lastUserSeq, entry.seq]
  }

  /** Forget a session that is gone. */
  forget(sessionId: string): void {
    this.sessions.delete(sessionId)
  }
}
