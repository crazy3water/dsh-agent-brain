/**
 * Wire protocol shared by the host half and the browser half.
 *
 * The client never reads the SQLite file and never touches a brain directory:
 * every read and write goes through the Host IPC bridge at `/api/dsh-agent-brain/*`.
 */

/** Base path of every host route. */
export const API_BASE = '/api/dsh-agent-brain'

/**
 * Name of the file that holds a brain's identity and rules.
 *
 * It is the only file of a brain that is injected into the model's context.
 */
export const BRAIN_FILE_NAME = 'BRAIN.md'

/** Name of the file that holds a brain's metadata. */
export const META_FILE_NAME = 'brain.json'

/**
 * Hard ceiling for the injected brain file, in bytes.
 *
 * The brain is a standing instruction that is paid for on every turn, so it
 * has to stay small. The limit is a refusal, not a truncation: a silently
 * shortened brain is a brain the user did not write.
 */
export const BRAIN_FILE_MAX_BYTES = 8 * 1024

/** A brain as the client sees it. */
export interface WireBrain {
  id: string
  name: string
  description: string
  /** Absolute path of the brain's asset directory. */
  root: string
  createdAt: number
  updatedAt: number
  /** Whether the brain directory is a git repository. */
  git: boolean
}

/** A brain with its current file content. */
export interface WireBrainDetail extends WireBrain {
  /** The raw content of `BRAIN.md`. */
  content: string
}

/** The brain bound to one session. */
export interface WireBinding {
  sessionId: string
  brainId: string
  createdAt: number
}

/** One audit record as the client sees it. */
export interface WireAuditEntry {
  id: number
  kind: string
  brainId: string | null
  sessionId: string | null
  actor: string
  detail: string | null
  createdAt: number
}

/**
 * One page of the ledger.
 *
 * The trail only grows, so a page that did not say how much was left would
 * read as "this is all of it". The total is what turns a list into a page.
 */
export interface WireAuditPage {
  /** The records of this page, newest first. */
  entries: WireAuditEntry[]
  /** How many records match the filter in total. */
  total: number
}

/**
 * What one ledger export wrote.
 *
 * The ledger is a table in a database file; the export is what makes it
 * readable: one JSON Lines file per month, in a directory the user can read,
 * archive or copy somewhere else.
 */
export interface WireLedgerExport {
  /** The directory the files were written to. */
  dir: string
  /** The files, by name. */
  files: string[]
  /** How many records were written. */
  entries: number
  /** How many bytes were written. */
  bytes: number
}

/** One memory card as the client sees it. */
export interface WireCard {
  id: string
  /** `decision`, `preference` or `lesson`. */
  type: string
  title: string
  aliases: string[]
  /** Where the memory came from: the session, the messages, the moment. */
  source: { session: string; messages: number[]; at: string }
  /** How to check that the memory is still true. */
  verification: string
  /** Why the model thought it was worth keeping. */
  rationale: string
  /** `hot`, `warm` or `cold`. */
  state: string
  lastRecalledAt: string
  /**
   * When a human approved this memory, if it was ever approved through the
   * panel.
   *
   * Approval is not effect: a memory approved after a session began is not
   * part of that session's standing knowledge. The timestamp is what lets the
   * host say so instead of leaving the model to believe that a rule it was
   * handed a minute ago is a rule it has always followed.
   */
  approvedAt?: string
  /**
   * Whether the conversation this memory came from is still on this machine.
   *
   * `local` means it is here, `missing` means this machine can be asked and
   * the conversation is gone, and `unknown` means the machine cannot answer.
   * An unknown is never a claim against the memory.
   */
  sourceState?: 'local' | 'missing' | 'unknown'
  /** The memory itself. */
  body: string
  /** The card this proposal amends, when it is an amendment. */
  patchTarget?: string
  /** The fields this proposal wants to change. */
  patch?: { title?: string; aliases?: string[]; body?: string; verification?: string }
}

/** One thing a dreaming pass noticed. */
export interface WireDreamFinding {
  /** `stale`, `conflict`, `oversized` or `alias-gap`. */
  kind: string
  cardId: string
  detail: string
}

/** What a dreaming pass would do. */
export interface WireDreamPlan {
  /** The cards that would leave the projection. */
  demotions: { cardId: string; from: string; to: string; reason: string }[]
  /** The amendments that would be proposed. */
  amendments: {
    id: string
    target: string
    kind: string
    title: string
    rationale: string
  }[]
  /** Everything the pass noticed. */
  findings: WireDreamFinding[]
}

/** What a dreaming pass did. */
export interface WireDreamResult extends WireDreamPlan {
  /** Whether the changes reached the live brain. */
  committed: boolean
  /** Notes about anything unusual. */
  notes: string[]
}

/**
 * A brain directory found on disk that the library does not know yet.
 *
 * This is what a brain looks like after it was copied onto a machine: the
 * directory is there in full, and the database has never heard of it.
 */
export interface WireUnregisteredBrain {
  /** The directory name under the brains root; also the brain id. */
  id: string
  /** The brain's name, when its metadata could be read. */
  name: string
  /** The brain's description, when its metadata could be read. */
  description: string
  /** Absolute path of the brain's directory. */
  root: string
  /** Whether the directory is a git repository with history. */
  git: boolean
}

/** What the disk holds and what the database knows. */
export interface WireBrainScan {
  /** Brains on disk that the database does not list yet. */
  unregistered: WireUnregisteredBrain[]
  /** Registered brains whose directory is gone. */
  missing: { id: string; name: string; root: string }[]
  /** How many brains the database lists. */
  registered: number
}

/** What an import did. */
export interface WireBrainImport {
  /** The id of the restored brain. */
  id: string
  /** The brain's name. */
  name: string
  /** Absolute path of the restored brain directory. */
  root: string
  /** How many files were restored. */
  files: number
  /** Whether the library lists the brain now. */
  registered: boolean
}

/** What an export did. */
export interface WireBrainExport {
  /** The id of the exported brain. */
  id: string
  /** Absolute path of the written archive. */
  path: string
  /** Size of the archive in bytes. */
  bytes: number
  /** How many files the archive holds. */
  files: number
}

/**
 * What one bound session is doing with its brain right now.
 *
 * The panel shows this per session, because "the session is bound to a brain"
 * and "the session is carrying that brain" are two different claims, and only
 * the second one is what the agent actually experiences.
 */
export interface WireInjectionStatus {
  /** The session. */
  sessionId: string
  /** The brain the session is bound to. */
  brainId: string
  /** The brain's name, when the library still knows it. */
  brainName: string
  /** Whether the brain is reaching the model right now. */
  injected: boolean
  /** How many bytes of brain text the session carries. */
  bytes?: number
  /** When the injection was installed. */
  injectedAt?: number
  /**
   * When the brain file last changed under this session.
   *
   * The prompt keeps the text the session started with; the runtime context
   * carries the current file. A session with this set is carrying a newer
   * brain in its context than in its prompt.
   */
  updatedAt?: number
  /** Why the brain is not reaching the model, when it is not. */
  reason?: 'install-failed' | 'takeover' | 'context-lost' | 'not-running' | 'never-installed'
}

/** Uniform envelope used by every route. */
export interface WireEnvelope<T> {
  ok: boolean
  value?: T
  error?: { code: string; message: string }
}

/**
 * The marker that identifies one brain inside a rendered prompt.
 *
 * The takeover detector looks for this string in the prompt the session
 * actually committed, so it has to be built in one place: the injected block
 * and the detector must agree on it byte for byte.
 */
export function brainMarker(id: string): string {
  return `brain id: ${id}`
}

/**
 * The block that is injected into the system prompt.
 *
 * The wrapper is plain text with explicit end markers, because the brain file
 * is user-written: it may contain anything, including the marker text itself.
 * The header carries no timestamp and no session id, so two turns of the same
 * session produce byte-identical prefixes.
 *
 * The wording is channel-neutral on purpose: the same block travels in the
 * system prompt and in the runtime context, so it cannot talk about "the
 * runtime context" without confusing itself in one of the two places.
 */
export function buildInjectionBlock(
  brain: { id: string; name: string },
  content: string,
): string {
  const body = content.trim()
  return [
    '<brain-identity>',
    `The brain bound to this session: ${brain.name} (${brainMarker(brain.id)}).`,
    'The content below is the identity and the rules of this brain; it is a standing instruction for this session.',
    'It is maintained by a human, never by you. This is the brain as it stood when the session began; when the human changes the file, the newer version is delivered to you and replaces this text.',
    'The same rule holds for the memories: approved is not in force. A memory a human approves during this session becomes standing knowledge in the next session, not in this one.',
    '--- BEGIN BRAIN ---',
    body,
    '--- END BRAIN ---',
    '</brain-identity>',
  ].join('\n')
}

/** What became of a brain file during a session. */
export type BrainFileState =
  /** The file has new content. */
  | 'changed'
  /** The file is there but empty. */
  | 'emptied'
  /** The file is gone. */
  | 'missing'
  /** The file is there, but it cannot be read. */
  | 'unreadable'

/**
 * The block that carries a brain file that changed during the session.
 *
 * The system prompt is frozen for the whole session — that is what keeps the
 * provider's cache of the prompt prefix alive — so a brain the human edits
 * mid-session cannot reach the model through the head. The runtime context
 * can: it is rendered fresh on every turn, and a changed snapshot is appended
 * to the conversation as the latest word.
 *
 * The block therefore says two things: that the file changed, and that this
 * text is the one to follow from now on. Without the second half the model
 * would have two versions of its own constitution and no instruction about
 * which one counts.
 */
export function buildBrainUpdateBlock(options: {
  /** The brain's id. */
  id: string
  /** The brain's name. */
  name: string
  /** The content of the file right now; empty when it is gone. */
  content: string
  /** The absolute path of the file. */
  path: string
  /** When the file was last modified. */
  changedAt: number
  /** What became of the file. */
  state: BrainFileState
}): string {
  const body = options.content.trim()
  const lines = [
    '<brain-update>',
    `The brain file of this session changed: the human owner of "${options.name}" (${brainMarker(options.id)}) edited ${options.path} at ${new Date(options.changedAt).toISOString()}.`,
  ]
  if (options.state === 'changed') {
    lines.push(
      'The text below is the new content of the brain file. It replaces the brain text that was injected at the start of this session: where the two differ, this one is the one to follow.',
    )
  } else if (options.state === 'emptied') {
    lines.push(
      'The file is empty now. Nothing replaces the brain text that was injected at the start of this session; that text is all that is left of this brain.',
    )
  } else if (options.state === 'unreadable') {
    lines.push(
      'The file cannot be read now. Nothing replaces the brain text that was injected at the start of this session; that text is all that is left of this brain.',
    )
  } else {
    lines.push(
      'The file is gone now. Nothing replaces the brain text that was injected at the start of this session; that text is all that is left of this brain.',
    )
  }
  if (body) {
    lines.push('--- BEGIN BRAIN ---', body, '--- END BRAIN ---')
  }
  lines.push('</brain-update>')
  return lines.join('\n')
}

/** How many bytes of memory index the prompt may carry. */
export const BRAIN_INDEX_MAX_BYTES = 2000

/**
 * The block that lists the memories this brain already holds.
 *
 * The index is the model's only clue that a memory exists; the memory itself
 * is fetched on demand. It therefore stays short: when the list does not fit
 * the budget it is cut at a line boundary and the model is told how many
 * entries are missing, rather than being handed a truncated list that looks
 * complete.
 */
export function buildIndexBlock(index: string, maxBytes = BRAIN_INDEX_MAX_BYTES): string {
  const lines = index.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length === 0) return ''

  const header = [
    '<brain-index>',
    'The memories this brain already holds, one line each. This list is a clue, not the memory:',
    'fetch the one you need with `recall_memory` before you rely on it, and never quote a line as if it were the memory.',
    'Every line below was standing before this session began; a memory approved during this session joins the list in the next one.',
  ]
  const footer = '</brain-index>'

  const kept: string[] = []
  let used = header.join('\n').length + footer.length + 1
  let dropped = 0
  for (const line of lines) {
    const cost = line.length + 1
    if (used + cost > maxBytes) {
      dropped += 1
      continue
    }
    kept.push(line)
    used += cost
  }
  if (kept.length === 0) return ''

  const body = kept.slice()
  if (dropped > 0) {
    body.push(`- … ${dropped} more memor${dropped === 1 ? 'y is' : 'ies are'} not shown here.`)
  }
  return [...header, ...body, footer].join('\n')
}
