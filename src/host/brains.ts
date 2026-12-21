/**
 * The brain asset directory.
 *
 * A brain is a directory. Everything that makes it a brain — its identity, its
 * rules, its history — lives in that one directory, so that copying the
 * directory is copying the brain. The directory is its own git repository:
 * the brain has a history, and every change to it is a commit a human can
 * read, review and revert.
 *
 * Layout:
 *
 *   ~/.agents/brain/<brain-id>/
 *     BRAIN.md      the identity and rules; injected into every turn
 *     brain.json    the metadata the library indexes
 *     .gitignore    render products never enter the history
 *     .git/         the brain's own history
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRAIN_FILE_MAX_BYTES, BRAIN_FILE_NAME, META_FILE_NAME } from '../shared/protocol'

/** The metadata file's shape. */
export interface BrainMeta {
  id: string
  name: string
  description: string
  createdAt: number
  version: number
}

/** Raised when a brain asset operation cannot be carried out. */
export class BrainAssetError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'BrainAssetError'
  }
}

/** The files of a brain are ignored by git except the ones that matter. */
const GITIGNORE = `# Rendered files of a brain are not committed: they are derived, not assets.
render/
`

/**
 * Turn a name into a filesystem-safe id.
 *
 * The id is a slug plus a short random suffix: the slug keeps the directory
 * readable, the suffix keeps two brains with the same name apart.
 */
export function makeBrainId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const safe = slug || 'brain'
  const suffix = Math.random().toString(36).slice(2, 8)
  return `${safe}-${suffix}`
}

/**
 * The template a new brain starts from.
 *
 * The sections are fixed, because a brain that is written as free prose is a
 * brain nobody can maintain. Each section has one job.
 */
export function brainTemplate(input: { name: string; description: string }): string {
  const description = input.description.trim() || '(no purpose written yet)'
  return `# ${input.name}

## Identity / 身份
- Name: ${input.name}
- Purpose: ${description}

## Rules / 必读
- (no rules written yet)

## Preferences / 偏好
- (no preferences written yet)

## Taboos / 禁忌
- (no taboos written yet)
`
}

/** Absolute path of a brain's identity file. */
export function brainFilePath(root: string): string {
  return join(root, BRAIN_FILE_NAME)
}

/** Absolute path of a brain's metadata file. */
export function metaFilePath(root: string): string {
  return join(root, META_FILE_NAME)
}

/**
 * Create a brain's directory and everything in it.
 */
export function createBrainAssets(input: {
  id: string
  name: string
  description: string
  root: string
}): void {
  if (existsSync(input.root)) {
    throw new BrainAssetError('brain/exists', `The brain directory already exists: ${input.root}`)
  }
  mkdirSync(input.root, { recursive: true })

  const meta: BrainMeta = {
    id: input.id,
    name: input.name,
    description: input.description,
    createdAt: Date.now(),
    version: 1,
  }
  writeFileSync(metaFilePath(input.root), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  writeFileSync(brainFilePath(input.root), brainTemplate(input), 'utf8')
  writeFileSync(join(input.root, '.gitignore'), GITIGNORE, 'utf8')
}

/**
 * Initialize the brain's git repository and record the first commit.
 *
 * A git failure must not lose the brain: the files are already on disk, so
 * the error is reported and the brain still works.
 */
export function initBrainRepository(root: string, logger?: { warn?: (m: string) => void }): boolean {
  try {
    execFileSync('git', ['init', '-q', root], { stdio: 'ignore' })
    execFileSync('git', ['-C', root, 'add', '-A'], { stdio: 'ignore' })
    execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'brain: initial state'], {
      stdio: 'ignore',
    })
    return true
  } catch (error) {
    logger?.warn?.(
      `[dsh-agent-brain] cannot create a git repository for ${root}: ${(error as Error)?.message ?? String(error)}`,
    )
    return false
  }
}

/** Whether a brain directory is a git repository. */
export function isGitRepository(root: string): boolean {
  try {
    return statSync(join(root, '.git')).isDirectory()
  } catch {
    return false
  }
}

/**
 * Read a brain's identity file.
 */
export function readBrainFile(root: string): string {
  try {
    return readFileSync(brainFilePath(root), 'utf8')
  } catch {
    return ''
  }
}

/**
 * Write a brain's identity file.
 *
 * The size limit is a refusal: a brain that is silently shortened is a brain
 * the user did not write.
 */
export function writeBrainFile(root: string, content: string): void {
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > BRAIN_FILE_MAX_BYTES) {
    throw new BrainAssetError(
      'brain/too-large',
      `${BRAIN_FILE_NAME} is over the limit (${bytes} > ${BRAIN_FILE_MAX_BYTES} bytes). Shorten it and try again.`,
    )
  }
  writeFileSync(brainFilePath(root), content, 'utf8')
}

/**
 * Record a commit after the brain file changed.
 */
export function commitBrainFile(root: string, message: string): boolean {
  try {
    execFileSync('git', ['-C', root, 'add', '-A'], { stdio: 'ignore' })
    execFileSync('git', ['-C', root, 'commit', '-q', '-m', message], { stdio: 'ignore' })
    return true
  } catch {
    // Nothing to commit, or no repository: the file is still written.
    return false
  }
}
