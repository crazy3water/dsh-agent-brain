/**
 * The brain library: the rules that live above the database.
 *
 * The store knows how to read and write rows. The library knows what a brain
 * *is*: a directory with a git history, an identity file with a size limit, a
 * binding that cannot be changed halfway through a session, and an audit trail
 * that records every one of those decisions.
 */
import { rmSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  WireAuditEntry,
  WireBinding,
  WireBrain,
  WireBrainDetail,
  WireBrainExport,
  WireBrainImport,
  WireBrainScan,
  WireCard,
  WireDreamPlan,
  WireDreamResult,
  WireInjectionStatus,
  WireLedgerExport,
  WireUnregisteredBrain,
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
import type { InjectionRegistry } from './injections'
import { exportLedger } from './ledger'
import { brainsRoot, resolveAgentsHome } from './paths'
import { discoverBrains, packBrain, readBrainMeta, restoreBrain } from './portability'
import type { SessionProbe, SourceOrigin } from './provenance'
import { sourceOrigin } from './provenance'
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
  /**
   * Where the conversations of this machine live.
   *
   * The locator is what lets a card say whether the conversation it came from
   * is still on this disk. It is optional: a plugin installed without one
   * simply cannot say anything about provenance, and says nothing rather than
   * guessing.
   */
  readonly locator?: SessionProbe
  /**
   * The brains that are reaching the model right now.
   *
   * The registry is what turns "the session is bound to a brain" into "the
   * session is carrying that brain". It is optional: without one the library
   * can still answer from the ledger, but it can only say what happened, not
   * what is true.
   */
  readonly injections?: InjectionRegistry
  /**
   * Where the ledger lives.
   *
   * The path is what the panel shows next to the ledger, so that a user who
   * wants to read, copy or back up the record knows where to look.
   */
  readonly databasePath?: string
  /**
   * Where the ledger is written out as files.
   *
   * The ledger itself is a table; this is the directory that holds the
   * exported copies, one file per month.
   */
  readonly ledgerDir?: string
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

  /**
   * When the standing layer of a session was written.
   *
   * The layer is frozen when the brain is injected: the rules, the index and
   * the list of memories the model was told about. A memory a human approves
   * after that moment is real, but this session did not start with it — so the
   * host can say so, instead of letting the model believe that a rule it was
   * handed two minutes ago is a rule it has always followed.
   *
   * The answer comes from the audit trail, so it survives a restart of the
   * plugin: the injection of a session is written down when it happens.
   */
  standingSince(sessionId: string): number | undefined {
    for (const row of this.store.listAudit({ sessionId, limit: 500 })) {
      if (row.kind === 'inject') return row.createdAt
    }
    return undefined
  }

  /**
   * What every bound session is doing with its brain right now.
   *
   * A binding says which brain a session was given; it does not say whether
   * that brain ever arrived. The answer comes from the registry of live
   * injections, and where the registry has nothing to say — the session is
   * not running, or the plugin was reloaded after the session started — the
   * ledger is asked instead, so the panel never shows a blank where it could
   * show a reason.
   */
  injectionStatus(): WireInjectionStatus[] {
    const live = new Map((this.options.injections?.list() ?? []).map(record => [record.sessionId, record]))
    return this.store.listAllBindings().map(binding => {
      const brain = this.store.getBrain(binding.brainId)
      const record = live.get(binding.sessionId)
      const base = {
        sessionId: binding.sessionId,
        brainId: binding.brainId,
        brainName: brain?.name ?? binding.brainId,
      }
      if (record) {
        return {
          ...base,
          injected: record.healthy,
          bytes: record.bytes,
          injectedAt: record.injectedAt,
          ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
          ...(record.reason ? { reason: record.reason } : {}),
        }
      }
      return { ...base, injected: false, reason: this.absenceReason(binding.sessionId) }
    })
  }

  /**
   * Why a session is not carrying its brain, when it is not running.
   *
   * The ledger is read newest first, so the first thing that matches is the
   * last thing that happened to the session.
   */
  private absenceReason(sessionId: string): WireInjectionStatus['reason'] {
    for (const row of this.store.listAudit({ sessionId, limit: 200 })) {
      if (row.kind === 'inject.absent') return 'install-failed'
      if (row.kind === 'inject.takeover') return 'takeover'
      if (row.kind === 'inject.lost') return 'context-lost'
      if (row.kind === 'inject') return 'not-running'
    }
    return 'never-installed'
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
   * The whole ledger, with no cap.
   *
   * Only an export asks for this: the panel shows a page, but a file that is
   * written out has to hold everything or it is a lie.
   */
  everyAudit(): WireAuditEntry[] {
    return this.store.listAllAudit().map((entry) => ({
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
   * One page of the ledger, with the number of records behind it.
   *
   * The panel shows the newest rows and says how many there are in all, so
   * that a long trail reads as a long trail instead of as the whole truth.
   */
  auditPage(filter: { brainId?: string; sessionId?: string; limit?: number } = {}): {
    entries: WireAuditEntry[]
    total: number
  } {
    return {
      entries: this.audit(filter),
      total: this.store.countAudit(filter),
    }
  }

  /**
   * Where the ledger is kept.
   *
   * The ledger is a table inside the plugin's database, not a text file: it
   * is appended to and never rewritten, and it survives a restart of the
   * plugin. The path is what the panel shows, because "the ledger" is
   * otherwise a thing the user has no way to find.
   */
  ledgerLocation(): string {
    return this.options.databasePath ?? ''
  }

  /**
   * Where the ledger is written out as files.
   *
   * The database is one growing file; the export is a directory of monthly
   * files. A person who wants to read the trail, archive it or move it to
   * another machine needs the second one, and needs to know where it is.
   */
  ledgerExportLocation(): string {
    return this.options.ledgerDir ?? ''
  }

  /**
   * Write the whole ledger out as files, one per month.
   *
   * The database file grows with the trail; the export is what makes the
   * trail readable, archivable and copyable. The month is a UTC month, so a
   * file name always sorts into the order things happened.
   */
  exportLedger(): WireLedgerExport {
    const dir = this.options.ledgerDir ?? ''
    if (!dir) throw new BrainAssetError('brain/no-ledger-dir', 'The ledger has no directory')
    const entries = this.everyAudit()
    const result = exportLedger({ dir, entries })
    this.store.appendAudit({
      kind: 'ledger.exported',
      actor: 'user',
      detail: JSON.stringify({ dir, files: result.files, entries: result.entries }),
    })
    return result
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
    return this.cardToWire(card)
  }

  /** The proposals of a brain that are waiting for a decision. */
  listProposals(brainId: string): WireCard[] {
    const brain = this.store.getBrain(brainId)
    if (!brain) return []
    return listCards(brain.root, 'proposal').map((card) => this.cardToWire(card))
  }

  /** The approved memories of a brain. */
  listMemories(brainId: string): WireCard[] {
    const brain = this.store.getBrain(brainId)
    if (!brain) return []
    return listCards(brain.root, 'memory').map((card) => this.cardToWire(card))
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
    return this.cardToWire(card)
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
    return this.cardToWire(card)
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
    return this.cardToWire(card)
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

  /**
   * What the disk holds and what the database knows.
   *
   * A brain is a directory; the list of brains is a table. Copy the directory
   * to another machine and the two drift apart, so this asks the question
   * that keeps them honest: is there a brain on disk that the library has
   * never heard of, and is there a brain in the library whose directory is
   * gone?
   */
  scanBrains(): WireBrainScan {
    const known = this.store.listBrains()
    const report = discoverBrains({
      root: this.brainsDirectory,
      known: known.map((brain) => ({ id: brain.id, root: brain.root, name: brain.name })),
    })
    const unregistered: WireUnregisteredBrain[] = report.unregistered.map((brain) => ({
      id: brain.id,
      name: brain.meta?.name ?? brain.id,
      description: brain.meta?.description ?? '',
      root: brain.root,
      git: brain.git,
    }))
    return {
      unregistered,
      missing: report.missing.map((brain) => ({
        id: brain.id,
        name: brain.name,
        root: brain.root,
      })),
      registered: known.length,
    }
  }

  /**
   * Register the brains that are on disk but not in the database.
   *
   * This is the other half of the copy: the directory arrived in full — files,
   * memories, git history — and all that was missing was the row that tells
   * the library the brain exists. Nothing is rewritten here; the brain on disk
   * is the brain that gets registered, byte for byte.
   */
  adoptBrains(): {
    registered: WireBrain[]
    missing: { id: string; name: string; root: string }[]
  } {
    const scan = this.scanBrains()
    const registered: WireBrain[] = []
    for (const found of scan.unregistered) {
      try {
        const brain = this.store.createBrain({
          id: found.id,
          name: found.name,
          description: found.description,
          root: found.root,
        })
        this.store.appendAudit({
          kind: 'brain.adopted',
          brainId: found.id,
          actor: 'user',
          detail: JSON.stringify({ root: found.root, git: found.git }),
        })
        registered.push(this.toWire(brain))
      } catch (error) {
        // A brain whose id is taken under another path cannot be registered
        // under this id; it is the user's directory to reconcile, not a crash.
        this.options.logger?.warn?.(
          `dsh-agent-brain: the brain at ${found.root} could not be registered: ${
            (error as Error)?.message ?? String(error)
          }`,
        )
      }
    }
    return { registered, missing: scan.missing }
  }

  /**
   * Write a brain to a single archive.
   *
   * The whole directory travels, `.git` included: a brain whose history stayed
   * behind is a brain with half its memory, because the history is where the
   * decisions were made.
   */
  exportBrain(id: string, target?: string): WireBrainExport {
    const brain = this.store.getBrain(id)
    if (!brain) throw new BrainAssetError('brain/not-found', `Brain ${id} does not exist`)

    const path = target && target.trim() !== '' ? resolve(target) : this.defaultExportPath(id)
    let packed
    try {
      packed = packBrain({ root: brain.root, target: path })
    } catch (error) {
      throw new BrainAssetError(
        'brain/export-failed',
        error instanceof Error ? error.message : String(error),
      )
    }

    this.store.appendAudit({
      kind: 'brain.exported',
      brainId: id,
      actor: 'user',
      detail: JSON.stringify({ path: packed.path, bytes: packed.bytes, files: packed.files }),
    })
    return { id, path: packed.path, bytes: packed.bytes, files: packed.files }
  }

  /**
   * Restore a brain from an archive.
   *
   * The archive is either a path on this machine or the bytes themselves. A
   * brain that is already there is never overwritten by accident: replacing
   * the history of a brain the user still has is not a decision this method
   * may take on its own.
   */
  importBrain(input: {
    /** Absolute path of a `.tar.gz` on this machine. */
    path?: string
    /** The archive itself, base64-encoded. */
    archiveBase64?: string
    /** Restore under this id instead of the one in the archive. */
    id?: string
    /** Replace a brain that is already there. */
    overwrite?: boolean
  }): WireBrainImport {
    const bytes = this.readArchive(input)

    let restored
    try {
      restored = restoreBrain({
        archive: bytes,
        root: this.brainsDirectory,
        ...(input.id && input.id.trim() !== '' ? { id: input.id.trim() } : {}),
        ...(input.overwrite === true ? { overwrite: true } : {}),
      })
    } catch (error) {
      throw new BrainAssetError(
        'brain/import-failed',
        error instanceof Error ? error.message : String(error),
      )
    }

    const meta = readBrainMeta(restored.root)
    const name = meta?.name ?? restored.id
    let registered = false
    if (!this.store.getBrain(restored.id)) {
      this.store.createBrain({
        id: restored.id,
        name,
        description: meta?.description ?? '',
        root: restored.root,
      })
      registered = true
    }

    this.store.appendAudit({
      kind: 'brain.imported',
      brainId: restored.id,
      actor: 'user',
      detail: JSON.stringify({ root: restored.root, files: restored.files, registered }),
    })

    return {
      id: restored.id,
      name,
      root: restored.root,
      files: restored.files,
      registered,
    }
  }

  /** Where an exported brain goes when the caller does not say. */
  private defaultExportPath(id: string): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    return join(this.agentsHome, 'brain-exports', `${id}-${stamp}.tar.gz`)
  }

  /** The archive bytes, from a path or from the payload itself. */
  private readArchive(input: { path?: string; archiveBase64?: string }): Buffer {
    const path = input.path?.trim()
    if (path) {
      if (!isAbsolute(path)) {
        throw new BrainAssetError('brain/import-failed', `The archive path must be absolute: ${path}`)
      }
      try {
        return readFileSync(path)
      } catch (error) {
        throw new BrainAssetError(
          'brain/import-failed',
          `The archive at ${path} could not be read: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
    const encoded = input.archiveBase64?.trim()
    if (encoded) {
      try {
        return Buffer.from(encoded, 'base64')
      } catch (error) {
        throw new BrainAssetError(
          'brain/import-failed',
          `The archive could not be decoded: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
    throw new BrainAssetError(
      'brain/import-failed',
      'An import needs the path of an archive on this machine, or the archive itself.',
    )
  }

  /** The agents home this library works in. */
  private get agentsHome(): string {
    return resolveAgentsHome(this.options.root)
  }

  /** The directory that holds the brain directories. */
  private get brainsDirectory(): string {
    return brainsRoot(this.options.root)
  }

  /**
   * A card as the client sees it, with where its origin stands.
   *
   * The origin is only claimed when this machine can be asked: a machine that
   * cannot answer says "unknown", which is never a claim against the card.
   */
  private cardToWire(card: MemoryCard): WireCard {
    return toWireCard(card, this.originOf(card))
  }

  /** Where a card's origin stands, when this machine can say. */
  private originOf(card: MemoryCard): SourceOrigin | undefined {
    const locator = this.options.locator
    if (!locator) return undefined
    try {
      return sourceOrigin(card.source, locator)
    } catch {
      // A provenance check must never break a memory.
      return undefined
    }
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

/**
 * Turn a card into the shape the client sees.
 *
 * The origin is optional: without a locator on this machine there is nothing
 * to say about it, and an absent answer is honest where a guessed one is not.
 */
function toWireCard(card: MemoryCard, origin?: SourceOrigin): WireCard {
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
    ...(card.approvedAt ? { approvedAt: card.approvedAt } : {}),
    ...(origin ? { sourceState: origin.state } : {}),
    body: card.body,
    ...(card.patchTarget ? { patchTarget: card.patchTarget } : {}),
    ...(card.patch ? { patch: { ...card.patch } } : {}),
  }
}

/** The absolute path of a brain's identity file, for error messages. */
export function describeBrainFile(root: string): string {
  return brainFilePath(root)
}
