/**
 * The brain library: the rules that live above the database.
 *
 * The store knows how to read and write rows. The library knows what a brain
 * *is*: a directory with a git history, an identity file with a size limit, a
 * binding that cannot be changed halfway through a session, and an audit trail
 * that records every one of those decisions.
 */
import { rmSync } from 'node:fs'
import type {
  WireAuditEntry,
  WireBinding,
  WireBrain,
  WireBrainDetail,
} from '../shared/protocol'
import {
  BrainAssetError,
  brainFilePath,
  commitBrainFile,
  createBrainAssets,
  initBrainRepository,
  isGitRepository,
  makeBrainId,
  readBrainFile,
  writeBrainFile,
} from './brains'
import { brainsRoot } from './paths'
import type { BrainStore } from './store'

/** Options accepted by {@link BrainLibrary}. */
export interface BrainLibraryOptions {
  /** Where the brain directories live. */
  readonly root?: string
  /** Logger for warnings that must not stop the plugin. */
  readonly logger?: { warn?: (message: string) => void; info?: (message: string) => void }
}

/**
 * The brain library.
 */
export class BrainLibrary {
  constructor(
    private readonly store: BrainStore,
    private readonly options: BrainLibraryOptions = {},
  ) {}

  /** Every brain, newest first. */
  listBrains(): WireBrain[] {
    return this.store.listBrains().map((brain) => this.toWire(brain))
  }

  /** One brain with its identity file. */
  getBrain(id: string): WireBrainDetail | undefined {
    const brain = this.store.getBrain(id)
    if (!brain) return undefined
    return { ...this.toWire(brain), content: readBrainFile(brain.root) }
  }

  /**
   * Create a brain: the directory, the identity file, the git history and the
   * library row.
   */
  createBrain(input: { name: string; description: string }): WireBrain {
    const name = input.name.trim()
    if (!name) throw new BrainAssetError('brain/bad-name', 'A brain needs a name')
    const description = input.description.trim()

    const id = makeBrainId(name)
    const root = brainsRoot(this.options.root)
    const brainRoot = `${root}/${id}`

    createBrainAssets({ id, name, description, root: brainRoot })
    const git = initBrainRepository(brainRoot, this.options.logger)

    try {
      const brain = this.store.createBrain({ id, name, description, root: brainRoot })
      this.store.appendAudit({
        kind: 'brain.created',
        brainId: id,
        actor: 'user',
        detail: JSON.stringify({ name, git }),
      })
      return this.toWire(brain)
    } catch (error) {
      // The row failed: the directory would be an orphan that the library does
      // not know about, so it goes away with the row.
      try {
        rmSync(brainRoot, { recursive: true, force: true })
      } catch {
        // Nothing else can be done about it here.
      }
      throw error
    }
  }

  /**
   * Rewrite a brain's identity file.
   *
   * The file is the brain's constitution, so every change is a commit: the
   * history is what makes the brain reviewable.
   */
  updateBrainFile(id: string, content: string): WireBrainDetail {
    const brain = this.store.getBrain(id)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${id} does not exist`)
    writeBrainFile(brain.root, content)
    commitBrainFile(brain.root, 'brain: update BRAIN.md')
    const updated = this.store.updateBrain(id, {})
    const detail = this.getBrain(id)
    if (!detail) throw new BrainAssetError('brain/not-found', `Brain ${id} does not exist`)
    this.store.appendAudit({
      kind: 'brain.updated',
      brainId: id,
      actor: 'user',
      detail: JSON.stringify({
        bytes: Buffer.byteLength(content, 'utf8'),
        updatedAt: updated?.updatedAt ?? Date.now(),
      }),
    })
    return detail
  }

  /**
   * Bind one session to one brain.
   *
   * The binding is immutable. Switching the brain of a running session would
   * give the session two identities, so the user starts a new session instead.
   */
  bindSession(sessionId: string, brainId: string): WireBinding {
    const brain = this.store.getBrain(brainId)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${brainId} does not exist`)
    let binding: ReturnType<BrainStore['bindSession']>
    try {
      binding = this.store.bindSession(sessionId, brainId)
    } catch (error) {
      // The binding is immutable, so this is a request the user has to answer
      // with a new session — not a broken server.
      throw new BrainAssetError(
        'brain/already-bound',
        error instanceof Error ? error.message : String(error),
      )
    }
    this.store.appendAudit({
      kind: 'session.bound',
      brainId,
      sessionId,
      actor: 'user',
      detail: JSON.stringify({ brain: brain.name }),
    })
    return binding
  }

  /** Remove the binding of one session. */
  unbindSession(sessionId: string): boolean {
    const binding = this.store.getBinding(sessionId)
    const removed = this.store.unbindSession(sessionId)
    if (removed && binding) {
      this.store.appendAudit({
        kind: 'session.unbound',
        brainId: binding.brainId,
        sessionId,
        actor: 'user',
      })
    }
    return removed
  }

  /** The brain bound to one session, if any. */
  bindingOf(sessionId: string): { binding: WireBinding | null; brain: WireBrain | null } {
    const binding = this.store.getBinding(sessionId)
    if (!binding) return { binding: null, brain: null }
    const brain = this.store.getBrain(binding.brainId)
    return {
      binding: {
        sessionId: binding.sessionId,
        brainId: binding.brainId,
        createdAt: binding.createdAt,
      },
      brain: brain ? this.toWire(brain) : null,
    }
  }

  /** The audit trail, newest first. */
  audit(filter: { brainId?: string; sessionId?: string; limit?: number } = {}): WireAuditEntry[] {
    return this.store.listAudit(filter).map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      brainId: entry.brainId,
      sessionId: entry.sessionId,
      actor: entry.actor,
      detail: entry.detail,
      createdAt: entry.createdAt,
    }))
  }

  /** Library counters. */
  stats(): { brains: number; bindings: number; audit: number } {
    return this.store.stats()
  }

  /** Turn a stored brain into the shape the client sees. */
  private toWire(brain: {
    id: string
    name: string
    description: string
    root: string
    createdAt: number
    updatedAt: number
  }): WireBrain {
    return {
      id: brain.id,
      name: brain.name,
      description: brain.description,
      root: brain.root,
      createdAt: brain.createdAt,
      updatedAt: brain.updatedAt,
      git: isGitRepository(brain.root),
    }
  }
}

/** The absolute path of a brain's identity file, for error messages. */
export function describeBrainFile(root: string): string {
  return brainFilePath(root)
}
