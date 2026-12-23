/**
 * The brain file as it stands right now.
 *
 * A session freezes its brain when it starts: the text that goes into the
 * system prompt is byte-stable for the whole session, so the provider's cache
 * of the prompt prefix survives. That is the right trade for the head — the
 * head is paid for on every turn, and a head that moves is a head that is
 * paid for again.
 *
 * It is the wrong trade for the tail. A human who edits the brain file in the
 * middle of a session means it for the rest of that session, not for the next
 * one. The runtime context is the channel that can carry that: it is rendered
 * fresh on every turn, and a snapshot that differs from the previous one is
 * appended to the conversation as the latest word.
 *
 * This module holds the comparison — the content the session started with,
 * and the content on disk right now — and nothing else. What it decides is
 * which of the two the tail carries.
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { BRAIN_FILE_NAME, buildBrainUpdateBlock } from '../shared/protocol'
import type { BrainFileState } from '../shared/protocol'

/** What the host learns when the brain file moves under a running session. */
export interface LiveBrainChange {
  /** What became of the file. */
  state: BrainFileState
  /** How many bytes the file has now. */
  bytes: number
  /** When the file was last modified. */
  changedAt: number
  /** The content of the file; empty when it is gone. */
  content: string
}

/** What the live brain needs to know. */
export interface LiveBrainOptions {
  /** The brain's asset directory. */
  root: string
  /** The identity of the brain. */
  brain: { id: string; name: string }
  /** The content the session started with. */
  frozenContent: string
  /** The text the session started with: identity and memory index. */
  frozenText: string
  /** Called once for every change that is noticed. */
  onChange?: (change: LiveBrainChange) => void
  /** The clock; tests replace it. */
  now?: () => number
}

/**
 * One brain, watched.
 *
 * The watcher is cheap on purpose: it reads one small file and compares it
 * with a string it already holds. It is called on every assembly, which is
 * every turn, so anything heavier than that would show up in the latency of
 * the session.
 */
export class LiveBrain {
  private readonly options: LiveBrainOptions
  /** The change that was reported last, so a change is reported once. */
  private reported: LiveBrainChange | undefined

  constructor(options: LiveBrainOptions) {
    this.options = options
  }

  /**
   * The text the runtime context carries right now.
   *
   * While the file is what the session started with, this is the frozen
   * text: the tail then carries exactly what the head carries, which is what
   * keeps the two channels interchangeable as long as nothing happens.
   *
   * Once the file moves, the tail carries the new version instead, framed as
   * an update. The head keeps the old text on purpose — a head that moves
   * costs the session its cached prefix — and the update says plainly that it
   * replaces what the head holds.
   */
  text(): string {
    const file = join(this.options.root, BRAIN_FILE_NAME)
    let content = ''
    let exists = false
    let readable = true
    let changedAt = this.now()
    try {
      const stat = statSync(file)
      exists = true
      changedAt = stat.mtimeMs
    } catch {
      // The file is not there. That is a fact about the brain, not a failure.
    }
    try {
      content = readFileSync(file, 'utf8')
    } catch {
      // There is a file but it cannot be read, or there is no file at all.
      // The two are different facts, so they are told apart.
      readable = false
      content = ''
    }

    if (content === this.options.frozenContent && exists) {
      // Back to where the session started: there is nothing to announce, and
      // the next change is news again.
      this.reported = undefined
      return this.options.frozenText
    }

    const state: BrainFileState = !exists
      ? 'missing'
      : !readable
        ? 'unreadable'
        : content.trim() === ''
          ? 'emptied'
          : 'changed'
    const change: LiveBrainChange = {
      state,
      bytes: Buffer.byteLength(content, 'utf8'),
      changedAt,
      content,
    }
    if (!this.reported || this.reported.content !== content || this.reported.state !== state) {
      this.reported = change
      this.options.onChange?.(change)
    }

    return buildBrainUpdateBlock({
      id: this.options.brain.id,
      name: this.options.brain.name,
      content,
      path: file,
      changedAt,
      state,
    })
  }

  /** Whether the file has moved away from the content the session started with. */
  get changed(): boolean {
    return this.reported !== undefined
  }

  /** The clock. */
  private now(): number {
    return this.options.now?.() ?? Date.now()
  }
}
