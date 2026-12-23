/**
 * Whether the conversation a memory came from still exists on this machine.
 *
 * A card remembers the session it was written in. Copy a brain directory to
 * another machine and those session ids point at conversations that are not
 * there any more — the card's origin became a dangling pointer, and a human
 * has to see that at a glance.
 *
 * The answer has three states, not two. "Missing" is a claim about *this*
 * machine, so it may only be made when this machine can be asked at all: a
 * session root that is not there says nothing about the card, and neither
 * does an empty session id. Those are "unknown", and an unknown never counts
 * against a card.
 */
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { resolveDshHome } from './paths'

/**
 * How the session root is found.
 *
 * The root is the directory the harness persists conversations under; it is
 * `<DSH_HOME>/sessions` unless the machine says otherwise.
 */
export interface SessionRootOptions {
  /** Override for `$DSH_HOME`; the session root lives under it. */
  home?: string
  /** Override for the session root itself; wins over `home`. */
  root?: string
  /** The environment `$DSH_HOME` is read from. */
  env?: NodeJS.ProcessEnv
}

/**
 * The directory the harness keeps its persisted conversations in.
 *
 * The precedence is the one `paths.ts` uses for `$DSH_HOME` — an explicit
 * override, then the environment, then `~/.dsh` — so a brain that looks for
 * its own files and a brain that looks for its conversations agree on where
 * the machine keeps things.
 */
export function resolveSessionRoot(options?: SessionRootOptions): string {
  const root = options?.root?.trim()
  if (root) return resolve(root)
  return join(resolveDshHome(options?.home, options?.env ?? process.env), 'sessions')
}

/**
 * Escape a string into one safe path segment.
 *
 * This mirrors the harness rule (`dsh-session-persistence-jsonl`,
 * `encodeSegment`) exactly, because the directory names on disk were written
 * by that rule and nothing else can read them back.
 *
 * The copy is deliberate: the host half of a plugin may not import harness
 * packages at runtime — it is installed into a profile that cannot resolve
 * them — so the rule lives here instead of being imported.
 */
export function encodeSessionSegment(raw: string): string {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      out += ch
    } else {
      out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
    }
  }
  return out
}

/**
 * Undo {@link encodeSessionSegment}.
 *
 * A directory name written by the harness is decoded so it can be compared
 * with the session id a card carries: an id with a dot in it lives in a
 * directory called `~002E`, and the id is the only way back to it.
 */
export function decodeSessionSegment(segment: string): string {
  if (segment === '~002E') return '.'
  if (segment === '~002E~002E') return '..'
  let out = ''
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]
    if (ch === '~' && i + 4 < segment.length) {
      const hex = segment.slice(i + 1, i + 5)
      if (/^[0-9A-Fa-f]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16))
        i += 4
        continue
      }
    }
    out += ch
  }
  return out
}

/** One directory entry, as far as the locator cares. */
export interface SessionDirectoryEntry {
  /** The name of the entry. */
  readonly name: string
  /** Whether the entry is a directory; a symlink to one is not. */
  isDirectory(): boolean
  /** Whether the entry is a symlink. */
  isSymbolicLink(): boolean
}

/**
 * The slice of the filesystem the locator needs.
 *
 * Only one call, and only with `withFileTypes`: a locator that followed
 * symlinks could be walked out of the session root by a link and report a
 * conversation that is somewhere else entirely.
 */
export interface SessionFileSystem {
  /** The entries of a directory, without following symlinks. */
  readdirSync(path: string, options: { withFileTypes: true }): SessionDirectoryEntry[]
}

/** The filesystem the locator reads when it is not given one. */
const defaultFileSystem: SessionFileSystem = {
  readdirSync(path: string, options: { withFileTypes: true }): SessionDirectoryEntry[] {
    return readdirSync(path, options)
  },
}

/**
 * How the locator is set up.
 *
 * Every part of it can be replaced, so a test can point the locator at a
 * directory it made itself instead of monkey-patching the machine.
 */
export interface SessionLocatorOptions {
  /** Where the conversations live; wins over `home`. */
  root?: string
  /** Override for `$DSH_HOME`; the session root lives under it. */
  home?: string
  /** The environment `$DSH_HOME` is read from. */
  env?: NodeJS.ProcessEnv
  /** Replace the whole resolver; wins over `root` and `home`. */
  resolveRoot?: () => string
  /** The segment encoder; defaults to {@link encodeSessionSegment}. */
  encode?: (id: string) => string
  /** The filesystem to read; defaults to `node:fs`. */
  fs?: SessionFileSystem
}

/** Where a session id was found, if it was found. */
export interface SessionLocation {
  /** Whether the conversation is on this machine. */
  exists: boolean
  /** The directory that holds the conversation. */
  path?: string
}

/**
 * The part of a locator {@link sourceOrigin} needs.
 *
 * A structural type, so a caller may hand it something that can only answer
 * these two questions.
 */
export interface SessionProbe {
  /** Whether the session root can be read on this machine. */
  rootExists(): boolean
  /** Where a session lives, if it lives. */
  locate(sessionId: string): SessionLocation
}

/**
 * The conversations this machine still has.
 *
 * The harness groups sessions under a per-project directory (`--<slug>--`)
 * and names the session directory after the encoded session id, so a lookup
 * walks the project directories and compares the names it finds.
 *
 * The locator is a reader, not a service: it never throws. A missing
 * directory, an unreadable one and a name that makes no sense all mean "no
 * answer", because a provenance check must never break a memory recall.
 */
export class SessionLocator implements SessionProbe {
  private readonly root: string
  private readonly encode: (id: string) => string
  private readonly fs: SessionFileSystem

  constructor(options?: SessionLocatorOptions) {
    this.root = resolve(
      options?.resolveRoot
        ? options.resolveRoot()
        : resolveSessionRoot({ home: options?.home, root: options?.root, env: options?.env }),
    )
    this.encode = options?.encode ?? encodeSessionSegment
    this.fs = options?.fs ?? defaultFileSystem
  }

  /** The directory the conversations live in. */
  get sessionRoot(): string {
    return this.root
  }

  /** Whether the session root can be read on this machine. */
  rootExists(): boolean {
    return this.probe().state === 'ok'
  }

  /** Whether a conversation for this session id is still here. */
  has(sessionId: string): boolean {
    return this.locate(sessionId).exists
  }

  /**
   * The directory that holds a conversation.
   *
   * The id is matched two ways: against the encoded name the harness would
   * have written, and against the decoded name of every directory found. The
   * second way is what lets an id with a dot in it match its `~002E`
   * directory, and it keeps the locator working when the encoder is not the
   * harness's.
   */
  locate(sessionId: string): SessionLocation {
    if (!isUsableId(sessionId)) return { exists: false }
    const probe = this.probe()
    if (probe.state !== 'ok') return { exists: false }
    const encoded = this.safeEncode(sessionId)
    for (const project of projectDirs(probe.entries)) {
      const projectPath = join(this.root, project)
      for (const entry of this.readDir(projectPath)) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue
        if (entry.name === encoded || decodeSessionSegment(entry.name) === sessionId) {
          return { exists: true, path: join(projectPath, entry.name) }
        }
      }
    }
    return { exists: false }
  }

  /** The session ids found on this machine; for diagnostics, not for the panel. */
  list(): string[] {
    const probe = this.probe()
    if (probe.state !== 'ok') return []
    const ids: string[] = []
    for (const project of projectDirs(probe.entries)) {
      const projectPath = join(this.root, project)
      for (const entry of this.readDir(projectPath)) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue
        const id = decodeSessionSegment(entry.name)
        if (!ids.includes(id)) ids.push(id)
      }
    }
    return ids
  }

  /** What the session root looks like from here. */
  private probe(): RootProbe {
    let entries: SessionDirectoryEntry[]
    try {
      entries = this.fs.readdirSync(this.root, { withFileTypes: true })
    } catch (error) {
      return isMissing(error) ? { state: 'absent' } : { state: 'unreadable' }
    }
    return { state: 'ok', entries }
  }

  /** The entries of a directory, or nothing when it cannot be read. */
  private readDir(path: string): SessionDirectoryEntry[] {
    try {
      return this.fs.readdirSync(path, { withFileTypes: true })
    } catch {
      return []
    }
  }

  /** The encoded name of a session id, when the encoder is willing to give one. */
  private safeEncode(sessionId: string): string | undefined {
    try {
      return this.encode(sessionId)
    } catch {
      return undefined
    }
  }
}

/** What the session root looks like from here. */
type RootProbe =
  | { state: 'ok'; entries: SessionDirectoryEntry[] }
  | { state: 'absent' }
  | { state: 'unreadable' }

/** The part of a card's source this module reads. */
export interface CardSourceRef {
  /** The session the memory was derived from; absent when the card has none. */
  readonly session?: string | undefined
}

/** Where a card's origin stands on this machine. */
export interface SourceOrigin {
  /** Whether the conversation is here, gone, or beyond this machine's reach. */
  state: 'local' | 'missing' | 'unknown'
  /** Where the conversation lives, when it is here. */
  path?: string
}

/**
 * Say where a card's origin stands on this machine.
 *
 * "local" means the conversation is still here. "missing" means the machine
 * can be asked and the conversation is not there — the dangling pointer a
 * copied brain leaves behind. "unknown" means the machine cannot answer: no
 * session root, no session id, a directory that cannot be read.
 *
 * An unknown is never reported as missing. A machine that has never run a
 * session has no evidence against a card, and a card must not be blamed for
 * what the machine does not know.
 */
export function sourceOrigin(cardSource: CardSourceRef, locator: SessionProbe): SourceOrigin {
  const session = cardSource?.session ?? ''
  if (!isUsableId(session)) return { state: 'unknown' }
  if (!locator.rootExists()) return { state: 'unknown' }
  const found = locator.locate(session)
  if (!found.exists) return { state: 'missing' }
  return { state: 'local', path: found.path }
}

/**
 * Whether a session id can be asked about at all.
 *
 * An id that is blank names no conversation, and a blank id is a card that
 * never had a source.
 */
function isUsableId(sessionId: string): boolean {
  return typeof sessionId === 'string' && sessionId.trim() !== ''
}

/**
 * The project directories under the session root.
 *
 * Every first-level directory counts: the harness names them `--<slug>--`,
 * but a machine that has been around long enough has `_no-cwd` and other
 * names too. A symlink is not a project directory — following it could walk
 * out of the session root.
 */
function projectDirs(entries: SessionDirectoryEntry[]): string[] {
  const dirs: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    if (!entry.isDirectory()) continue
    dirs.push(entry.name)
  }
  return dirs
}

/**
 * Whether an error means "there is nothing there".
 *
 * Only `ENOENT` and `ENOTDIR` say that; every other failure means the
 * directory is there and cannot be read, which is a different answer.
 */
function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}
