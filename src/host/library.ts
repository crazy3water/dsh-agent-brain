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
  WireCard,
  WireDreamPlan,
  WireDreamResult,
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
import {
  approveProposal as approveCard,
  buildIndex,
  commitBrain,
  listCards,
  readCard,
  recallCard,
  rejectProposal as rejectCard,
  writeCard,
} from './cards'
import { type CardSource, type MemoryCard, type ProposalInput, makeCardId } from './card'
import { CardError } from './card-error'
import { planDreaming } from './dreaming/pass'
import type { DreamAmendmentPlan, DreamPlan } from './dreaming/pass'
import { runDreaming } from './dreaming/run'
import { brainsRoot } from './paths'
import type { BrainStore } from './store'

/** Options accepted by {@link BrainLibrary}. */
export interface BrainLibraryOptions {
  /** Where the brain directories live. */
  readonly root?: string
  /** Logger for warnings that must not stop the plugin. */
  readonly logger?: { warn?: (message: string) => void; info?: (message: string) => void }
  /**
   * Ask a model what the rules cannot see.
   *
   * The rules know the clock, the length of a body and the name of a card.
   * They do not know what a fact is, so they cannot tell that two memories
   * with different titles are the same thing. This is where the model is
   * asked, and everything it answers is a proposal — the same kind of
   * proposal the rules make, waiting in the same queue.
   */
  readonly consolidate?: (cards: MemoryCard[]) => Promise<ConsolidationOutcome>
}

/** What the model was asked, and what it said. */
export interface ConsolidationOutcome {
  /** The amendments the model proposed. */
  readonly amendments: DreamAmendmentPlan[]
  /** Notes about what happened, shown to whoever ran the dream. */
  readonly notes: readonly string[]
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

  /**
   * Record a proposal the model made.
   *
   * A proposal is not a memory: it waits in `proposals/` until a human rules
   * on it. The card id is the host's, so two proposals can never collide, and
   * the source is the host's too — the model never writes it.
   */
  addProposal(brainId: string, input: ProposalInput, source: CardSource): WireCard {
    const brain = this.store.getBrain(brainId)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${brainId} does not exist`)
    const id = this.uniqueCardId(brain.root, makeCardId(input.title))
    const card: MemoryCard = {
      id,
      type: input.type,
      title: input.title,
      aliases: input.aliases,
      source,
      verification: input.verification,
      rationale: input.rationale,
      state: 'warm',
      lastRecalledAt: '',
      body: input.body,
    }
    writeCard(brain.root, 'proposal', card)
    commitBrain(brain.root, `memory: propose ${id}`, 'model')
    this.store.appendAudit({
      kind: 'memory.proposed',
      brainId,
      actor: 'model',
      detail: JSON.stringify({ id, title: card.title, type: card.type }),
    })
    return toWireCard(card)
  }

  /** The proposals of a brain that are waiting for a decision. */
  listProposals(brainId: string): WireCard[] {
    const brain = this.store.getBrain(brainId)
    if (!brain) return []
    return listCards(brain.root, 'proposal').map(toWireCard)
  }

  /** The approved memories of a brain. */
  listMemories(brainId: string): WireCard[] {
    const brain = this.store.getBrain(brainId)
    if (!brain) return []
    return listCards(brain.root, 'memory').map(toWireCard)
  }

  /**
   * Record that a memory was used.
   *
   * The heat of a memory is the only ranking the brain has: what was used
   * stays, what was never used goes.
   */
  touchMemory(brainId: string, id: string): WireCard {
    const brain = this.store.getBrain(brainId)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${brainId} does not exist`)
    const card = recallCard(brain.root, id, new Date().toISOString(), { author: 'model' })
    this.store.appendAudit({
      kind: 'memory.recalled',
      brainId,
      actor: 'model',
      detail: JSON.stringify({ id, title: card.title }),
    })
    return toWireCard(card)
  }

  /**
   * Approve a proposal: it becomes a memory.
   *
   * The decision is recorded twice — once in the brain's git history and once
   * in the ledger — because the two answer different questions: the history
   * says what the brain became, the ledger says when it happened.
   */
  approveProposal(brainId: string, id: string): WireCard {
    const brain = this.store.getBrain(brainId)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${brainId} does not exist`)
    const card = approveCard(brain.root, id, { author: 'human' })
    this.store.appendAudit({
      kind: 'memory.approved',
      brainId,
      actor: 'user',
      detail: JSON.stringify({ id, title: card.title }),
    })
    return toWireCard(card)
  }

  /** Reject a proposal: it stays as history, with the reason attached. */
  rejectProposal(brainId: string, id: string, reason: string): WireCard {
    const brain = this.store.getBrain(brainId)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${brainId} does not exist`)
    const card = rejectCard(brain.root, id, reason, { author: 'human' })
    this.store.appendAudit({
      kind: 'memory.rejected',
      brainId,
      actor: 'user',
      detail: JSON.stringify({ id, title: card.title, reason }),
    })
    return toWireCard(card)
  }

  /** The projection of a brain: the short list of clues the model sees. */
  projection(brainId: string): string {
    const brain = this.store.getBrain(brainId)
    if (!brain) return ''
    return buildIndex(brain.root)
  }

  /**
   * What a dreaming pass would do to this brain.
   *
   * The plan is computed without touching anything, so the user can be shown
   * what the brain would forget and what it would like to change before
   * anything happens.
   */
  dreamPlan(brainId: string): WireDreamPlan {
    const brain = this.store.getBrain(brainId)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${brainId} does not exist`)
    return this.toWirePlan(planDreaming(brain.root))
  }

  /**
   * Dream one brain.
   *
   * The pass runs in a worktree and fast-forwards the live brain onto the
   * result, so a session that is reading the brain never sees it half-dreamed.
   * What the pass forgets, it forgets on its own; what it would change, it
   * only proposes.
   *
   * When a model is configured, it is asked first: the rules plan what they
   * can see, and the model plans what they cannot. Both sets of proposals
   * land in the same commit and wait in the same queue.
   */
  async dream(brainId: string): Promise<WireDreamResult> {
    const brain = this.store.getBrain(brainId)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${brainId} does not exist`)

    const notes: string[] = []
    let amendments: DreamAmendmentPlan[] = []
    if (this.options.consolidate) {
      try {
        const outcome = await this.options.consolidate(listCards(brain.root, 'memory'))
        amendments = [...outcome.amendments]
        notes.push(...outcome.notes)
      } catch (error) {
        const message = (error as Error)?.message ?? String(error)
        notes.push(`The model could not be asked, so the rules had the brain to themselves: ${message}`)
        this.options.logger?.warn?.(`dsh-agent-brain: the model could not be asked: ${message}`)
      }
    }

    const result = runDreaming(brain.root, { amendments })
    result.notes.push(...notes)
    this.store.appendAudit({
      kind: 'memory.dreamed',
      brainId,
      actor: 'dreaming',
      detail: JSON.stringify({
        demoted: result.demoted,
        proposed: result.proposed,
        committed: result.committed,
        modelProposals: amendments.length,
      }),
    })
    const plan = this.toWirePlan(result.plan)
    return { ...plan, committed: result.committed, notes: result.notes }
  }

  /** Turn a dream plan into the shape the client sees. */
  private toWirePlan(plan: DreamPlan): WireDreamPlan {
    return {
      demotions: plan.demotions.map((demotion) => ({
        cardId: demotion.cardId,
        from: demotion.from,
        to: demotion.to,
        reason: demotion.reason,
      })),
      amendments: plan.amendments.map((amendment) => ({
        id: amendment.id,
        target: amendment.target,
        kind: amendment.kind,
        title: amendment.title,
        rationale: amendment.rationale,
      })),
      findings: plan.findings.map((finding) => ({
        kind: finding.kind,
        cardId: finding.cardId,
        detail: finding.detail,
      })),
    }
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

  /** A card id that is not taken yet. */
  private uniqueCardId(root: string, base: string): string {
    if (!readCard(root, 'proposal', base) && !readCard(root, 'memory', base)) return base
    for (let suffix = 2; suffix < 100; suffix += 1) {
      const candidate = `${base}-${suffix}`
      if (!readCard(root, 'proposal', candidate) && !readCard(root, 'memory', candidate)) {
        return candidate
      }
    }
    return `${base}-${Date.now().toString(36)}`
  }
}

/** Turn a card into the shape the client sees. */
function toWireCard(card: MemoryCard): WireCard {
  return {
    id: card.id,
    type: card.type,
    title: card.title,
    aliases: card.aliases,
    source: { ...card.source, messages: [...card.source.messages] },
    verification: card.verification,
    rationale: card.rationale,
    state: card.state,
    lastRecalledAt: card.lastRecalledAt,
    body: card.body,
    ...(card.patchTarget ? { patchTarget: card.patchTarget } : {}),
    ...(card.patch ? { patch: { ...card.patch } } : {}),
  }
}

/** The absolute path of a brain's identity file, for error messages. */
export function describeBrainFile(root: string): string {
  return brainFilePath(root)
}
