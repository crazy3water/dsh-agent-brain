/**
 * Moving a brain between machines.
 *
 * A brain lives in a directory, but the list of brains lives in a database,
 * and the two drift apart: copy the directory to another machine and the
 * brain is there in full — files, memories, git history — while the database
 * on that machine has never heard of it. This module is the two halves of the
 * fix. It *discovers* what is on disk but not in the database, and it *moves*
 * a brain from one machine to another as a single archive.
 *
 * The archive is a plain `.tar.gz` whose entries all live under one
 * directory — the brain id — so that unpacking it with any tar gives back the
 * brain directory itself, and not its contents scattered into whatever
 * directory the user happened to be in.
 *
 * The tar and gzip layers are not written here: `archive.ts` already owns
 * that format, including the refusal to extract a member that points outside
 * the target directory. This module adds the brain-shaped rules on top.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createTarGz, extractTarGz, readTarGz, tarGzDirectory } from './archive'
import type { ArchiveEntry } from './archive'
import { isGitRepository } from './brains'
import { brainsRoot } from './paths'
import { BRAIN_FILE_NAME, META_FILE_NAME } from '../shared/protocol'

/** Raised when a portability operation cannot be carried out. */
export class PortabilityError extends Error {
  constructor(
    /** Machine-readable reason, e.g. `brain/missing`. */
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'PortabilityError'
  }
}

/** The metadata of a brain, as read from its `brain.json`. */
export interface DiscoveredBrainMeta {
  id: string
  name: string
  description: string
  createdAt: number
  version?: number
}

/** A brain directory found on disk. */
export interface DiscoveredBrain {
  /** Directory name under the brains root. */
  id: string
  /** Absolute path of the directory. */
  root: string
  /** Metadata read from brain.json, when the file is readable and parses. */
  meta?: DiscoveredBrainMeta
  /** Whether the directory looks like a brain (has brain.json or BRAIN.md). */
  looksLikeBrain: boolean
  /** Whether the directory is a git repository with history. */
  git: boolean
}

/** What the database knows and what the disk holds. */
export interface DiscoveryReport {
  /** Brain directories on disk that the database does not list. */
  unregistered: DiscoveredBrain[]
  /** Registered brains whose directory no longer exists. */
  missing: { id: string; root: string; name: string }[]
}

/** The result of packing a brain. */
export interface PackResult {
  /** Absolute path of the written archive. */
  path: string
  /** Size of the archive in bytes. */
  bytes: number
  /** Number of files inside. */
  files: number
}

/** The result of restoring a brain. */
export interface RestoreResult {
  /** Absolute path of the restored brain directory. */
  root: string
  /** The brain id (directory name) it was restored under. */
  id: string
  /** Number of files restored. */
  files: number
}

/**
 * Find the brains that are on disk but not in the database.
 *
 * The database is keyed by absolute path, so the comparison is a path
 * comparison: a directory that the database knows under a different id is
 * still reported, because the plugin would otherwise show a brain whose
 * directory it cannot find.
 *
 * A directory without a `brain.json` and without a `BRAIN.md` is not a brain
 * and is left alone, and a `brain.json` that does not parse is not a reason to
 * throw: the brain is on disk, and a broken metadata file is the user's
 * problem to see, not ours to hide.
 */
export function discoverBrains(options: {
  /** Brains root; defaults to `brainsRoot()`. */
  root?: string
  /** The roots the database knows about. */
  known?: { id: string; root: string; name: string }[]
}): DiscoveryReport {
  const root = resolve(options.root ?? brainsRoot())
  const known = options.known ?? []

  // The id the database uses for a given directory, if it has one.
  const knownIds = new Map<string, string>()
  for (const entry of known) knownIds.set(normalizePath(entry.root), entry.id)

  const unregistered: DiscoveredBrain[] = []
  for (const directory of listDirectories(root)) {
    const directoryRoot = join(root, directory)
    if (!looksLikeBrain(directoryRoot)) continue
    const knownId = knownIds.get(normalizePath(directoryRoot))
    if (knownId !== undefined && knownId === directory) continue

    const meta = readBrainMeta(directoryRoot)
    unregistered.push({
      id: directory,
      root: directoryRoot,
      ...(meta ? { meta } : {}),
      looksLikeBrain: true,
      git: isGitRepository(directoryRoot),
    })
  }

  const missing = known
    .filter((entry) => !isDirectory(entry.root))
    .map((entry) => ({ id: entry.id, root: entry.root, name: entry.name }))

  return { unregistered, missing }
}

/**
 * Pack a brain directory into a single `.tar.gz`.
 *
 * The whole directory travels, `.git` included: a brain whose history stayed
 * behind is a brain with half its memory, because the history is where the
 * decisions were made.
 *
 * Symlinks are stored as symlinks and never followed, so a link that points
 * out of the brain cannot smuggle another directory into the archive.
 */
export function packBrain(options: {
  /** The brain's asset directory. */
  root: string
  /** Where to write the archive. */
  target: string
  /** Include the `.git` directory (default true). */
  includeGit?: boolean
}): PackResult {
  const source = resolve(options.root)
  if (!isDirectory(source)) {
    throw new PortabilityError('brain/missing', `There is no brain directory at ${source}`)
  }

  const brainId = basename(source)
  if (!isSafeName(brainId)) {
    throw new PortabilityError('brain/missing', `"${source}" is not a brain directory with a usable name`)
  }

  const includeGit = options.includeGit !== false
  const target = resolve(options.target)

  // The archive lives next to the brain, or anywhere else the caller says;
  // but it never lands outside its own directory, and a previous archive of
  // the same brain inside the brain is not part of the brain.
  const targetInsideSource = isInside(source, target) ? toPosix(relative(source, target)) : undefined

  const contents = tarGzDirectory(source, {
    filter: (relativePath: string): boolean => {
      if (!includeGit && (relativePath === '.git' || relativePath.startsWith('.git/'))) return false
      if (targetInsideSource !== undefined && relativePath === targetInsideSource) return false
      return true
    },
  })

  const entries = readTarGz(contents).map((entry): ArchiveEntry => ({
    ...entry,
    path: `${brainId}/${entry.path}`,
  }))

  // Every entry has to stay inside the brain directory: the archive is
  // written once, but it is unpacked somewhere else, and an entry that
  // points out of the brain would point out of the target too.
  for (const entry of entries) {
    const relativePath = entry.path.slice(brainId.length + 1)
    if (isAbsolute(relativePath) || relativePath.split('/').includes('..')) {
      throw new PortabilityError(
        'brain/bad-archive',
        `The brain contains an entry that leaves its directory: "${entry.path}"`,
      )
    }
  }

  const archive = createTarGz(entries)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, archive)

  return {
    path: target,
    bytes: archive.length,
    files: entries.filter((entry) => entry.directory !== true).length,
  }
}

/**
 * Restore a brain from a `.tar.gz` into the brains root.
 *
 * The brain id comes from the archive: the id in its `brain.json`, else the
 * directory name the archive was written under, else the caller's id. An
 * explicit id always wins, because "restore this as *that* brain" is the
 * one thing the caller knows that the archive cannot.
 *
 * An existing directory is never overwritten by accident: restoring over a
 * brain the user still has would silently replace their history.
 */
export function restoreBrain(options: {
  /** The archive bytes. */
  archive: Buffer
  /** Brains root to restore into; defaults to `brainsRoot()`. */
  root?: string
  /** Force a different id than the one inside the archive. */
  id?: string
  /** Replace a brain that is already there. */
  overwrite?: boolean
}): RestoreResult {
  const root = resolve(options.root ?? brainsRoot())

  let entries: ArchiveEntry[]
  try {
    entries = readTarGz(options.archive)
  } catch (error) {
    throw new PortabilityError('brain/bad-archive', `The archive cannot be read: ${describeError(error)}`)
  }

  // The archive is hostile input until it has been looked at: an entry that
  // is absolute or that walks out of the target directory is refused before
  // anything is written.
  for (const entry of entries) {
    if (isAbsolute(entry.path)) {
      throw new PortabilityError(
        'brain/bad-archive',
        `The archive contains an absolute path: "${entry.path}"`,
      )
    }
    if (entry.path.split('/').includes('..')) {
      throw new PortabilityError(
        'brain/bad-archive',
        `The archive contains a path that leaves the target directory: "${entry.path}"`,
      )
    }
  }

  const recorded = recordedDirectoryName(entries)
  const id = options.id ?? archiveMetaId(entries) ?? recorded
  if (id === undefined || !isSafeName(id)) {
    throw new PortabilityError(
      'brain/bad-archive',
      'The archive does not say which brain it is, and no id was given.',
    )
  }

  const target = join(root, id)
  if (existsSync(target)) {
    if (options.overwrite !== true) {
      throw new PortabilityError('brain/exists', `There is already a brain at ${target}`)
    }
    // Overwriting means replacing: the old files that the new archive does
    // not carry must not survive inside the new brain.
    rmSync(target, { recursive: true, force: true })
  }

  let written: string[]
  try {
    written = extractTarGz(options.archive, target, { strip: recorded === undefined ? 0 : 1 })
  } catch (error) {
    throw new PortabilityError(
      'brain/bad-archive',
      `The archive cannot be unpacked: ${describeError(error)}`,
    )
  }

  if (!looksLikeBrain(target)) {
    rmSync(target, { recursive: true, force: true })
    throw new PortabilityError(
      'brain/not-a-brain',
      `The archive does not contain a brain: no ${META_FILE_NAME} and no ${BRAIN_FILE_NAME}.`,
    )
  }

  return {
    root: target,
    id,
    files: countFiles(target, written),
  }
}

/**
 * How many files the restore actually put on disk.
 *
 * The archive says how many members it had; the disk says how many files
 * there are now. The second number is the one the caller can use.
 */
function countFiles(root: string, written: string[]): number {
  let files = 0
  for (const relativePath of written) {
    try {
      if (!lstatSync(join(root, relativePath)).isDirectory()) files += 1
    } catch {
      // A member that could not be written is not a file.
    }
  }
  return files
}

/**
 * The directories under a path, ignoring dot-directories.
 *
 * The `.git` of a brain lives inside the brain, not next to it, but a
 * directory that starts with a dot is never a brain id the plugin made.
 */
function listDirectories(root: string): string[] {
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return []
  }
  const directories: string[] = []
  for (const name of names.sort()) {
    if (name.startsWith('.')) continue
    if (!isDirectory(join(root, name))) continue
    directories.push(name)
  }
  return directories
}

/**
 * Whether a directory holds a brain.
 *
 * Either file is enough: the identity file may exist before the metadata
 * does, and a brain whose metadata is lost is still a brain.
 */
function looksLikeBrain(root: string): boolean {
  return existsSync(join(root, META_FILE_NAME)) || existsSync(join(root, BRAIN_FILE_NAME))
}

/**
 * Read a brain's metadata, and give up quietly when it is not readable.
 *
 * A brain whose metadata is broken is still a brain: the identity file and
 * the memories are there. So the failure is a missing answer, not an error.
 */
export function readBrainMeta(root: string): DiscoveredBrainMeta | undefined {
  let raw: string
  try {
    raw = readFileSync(join(root, META_FILE_NAME), 'utf8')
  } catch {
    return undefined
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined

  const record = parsed as Record<string, unknown>
  if (typeof record.id !== 'string' || record.id === '') return undefined
  if (typeof record.name !== 'string') return undefined

  const version = typeof record.version === 'number' && Number.isFinite(record.version) ? record.version : undefined
  return {
    id: record.id,
    name: record.name,
    description: typeof record.description === 'string' ? record.description : '',
    createdAt:
      typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : 0,
    ...(version !== undefined ? { version } : {}),
  }
}

/**
 * The directory an archive was written under, if it says so.
 *
 * Every entry of a packed brain lives under one directory, the brain id. An
 * archive whose entries do not share a first component was not written by
 * this module and is taken apart as it is.
 */
function recordedDirectoryName(entries: ArchiveEntry[]): string | undefined {
  if (entries.length === 0) return undefined
  const parts = entries.map((entry) => entry.path.split('/'))
  const first = parts[0]?.[0]
  if (!first) return undefined
  for (const segments of parts) {
    if (segments[0] !== first) return undefined
  }
  // One file alone is not a directory: a flat archive has no recorded name.
  if (!parts.some((segments) => segments.length >= 2)) return undefined
  return first
}

/**
 * The brain id written in an archive's `brain.json`.
 */
function archiveMetaId(entries: ArchiveEntry[]): string | undefined {
  const candidates = entries
    .filter((entry) => entry.directory !== true && basename(entry.path) === META_FILE_NAME)
    .sort((left, right) => left.path.split('/').length - right.path.split('/').length)

  for (const candidate of candidates) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate.data.toString('utf8'))
    } catch {
      continue
    }
    if (typeof parsed !== 'object' || parsed === null) continue
    const id = (parsed as Record<string, unknown>).id
    if (typeof id === 'string' && id !== '' && isSafeName(id)) return id
  }
  return undefined
}

/**
 * Whether a name can be used as a directory name.
 */
function isSafeName(value: string): boolean {
  if (value === '' || value === '.' || value === '..') return false
  if (value.includes('/') || value.includes('\\')) return false
  return !isAbsolute(value)
}

/**
 * Whether a path is a directory that exists.
 */
function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * A path in the shape the database stores it in.
 */
function normalizePath(value: string): string {
  const resolved = resolve(value)
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved
}

/**
 * Whether a path is inside a directory.
 */
function isInside(root: string, candidate: string): boolean {
  const from = normalizePath(root)
  const to = normalizePath(candidate)
  return to === from || to.startsWith(`${from}${sep}`)
}

/**
 * A relative path with slashes, so that it can be compared with the paths
 * inside an archive.
 */
function toPosix(value: string): string {
  return value.split(sep).join('/')
}

/**
 * Turn an unknown thrown value into a sentence.
 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
