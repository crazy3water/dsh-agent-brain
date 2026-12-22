/**
 * Running a dreaming pass.
 *
 * The pass is planned in one place (`planDreaming`) and carried out in
 * another, and the gap between them is a git worktree.
 *
 * The reason is visibility. A brain is read while it is being dreamed: a
 * session that starts mid-pass must not see a half-dreamed hippocampus. So
 * the pass works on a separate checkout of the brain's repository, commits
 * there, and only then fast-forwards the live brain onto that commit. If
 * anything moved underneath, the fast-forward refuses and nothing is applied —
 * a dream never overwrites a memory that was written while it was dreaming.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type MemoryCard } from '../card'
import { buildIndex, commitBrain, draftAmendment, listCards, writeCard } from '../cards'
import {
  type DreamFinding,
  type DreamOptions,
  type DreamPlan,
  type DreamAmendmentPlan,
  dreamSource,
  planDreaming,
} from './pass'

/** What a dreaming pass did. */
export interface DreamResult {
  /** The cards that left the projection. */
  demoted: string[]
  /** The proposals that were drafted for the user to rule on. */
  proposed: string[]
  /** The plan that was applied, with the reasons it gave. */
  plan: DreamPlan
  /** Everything the pass noticed. */
  findings: DreamFinding[]
  /** Whether the changes reached the live brain. */
  committed: boolean
  /** Notes about anything unusual. */
  notes: string[]
}

/** The knobs of a dreaming run. */
export interface DreamRunOptions extends DreamOptions {
  /** The branch the dream is committed on. Defaults to `dream/<stamp>`. */
  branch?: string
  /** Who is credited with the commit. Defaults to `dreaming`. */
  author?: string
  /**
   * Amendments that did not come from the rules.
   *
   * The second layer of the dream — the model — hands its amendments over
   * here, so they are drafted in the same worktree and committed in the same
   * commit as everything else. A proposal the model wrote and a proposal the
   * rules wrote are the same kind of thing: a note about a memory, waiting
   * for a human.
   */
  amendments?: DreamAmendmentPlan[]
}

/**
 * Dream one brain.
 *
 * The demotions are applied directly — a stale memory leaving the projection
 * is not a decision a human has to make, and it is reversible from the git
 * history. The amendments are drafted as proposals and wait in the approval
 * queue like everything else.
 */
export function runDreaming(root: string, options: DreamRunOptions = {}): DreamResult {
  const plan = planDreaming(root, options)
  // The amendments the model wrote join the ones the rules wrote. The rules
  // own the first four kinds; the model owns the last three; the queue does
  // not care who wrote what.
  for (const amendment of options.amendments ?? []) {
    if (plan.amendments.some((existing) => existing.id === amendment.id)) continue
    plan.amendments.push(amendment)
    plan.findings.push({
      kind: amendment.kind,
      cardId: amendment.target,
      detail: amendment.rationale,
    })
  }
  const result: DreamResult = {
    demoted: [],
    proposed: [],
    plan,
    findings: plan.findings,
    committed: false,
    notes: [],
  }

  if (plan.demotions.length === 0 && plan.amendments.length === 0) {
    result.notes.push('Nothing to dream about.')
    return result
  }

  const at = options.now ?? new Date()
  const stamp = at.toISOString().replace(/[:.]/g, '-')
  const branch = options.branch ?? `dream/${stamp}`
  const author = options.author ?? 'dreaming'
  const worktree = join(tmpdir(), `dsh-agent-brain-dream-${stamp}`)

  // The brain keeps its invariant: every change is a commit. Anything that was
  // still waiting was most likely written by a human — the plugin commits its
  // own writes as it makes them — so it is committed as such before the dream
  // starts. The dream then branches from a brain that holds everything it
  // holds, and the worktree really is a copy of what the model would read.
  const pending = git(root, ['status', '--porcelain'])
  if (pending.stdout.trim().length > 0) {
    commitBrain(root, 'brain: pending changes', 'human')
    result.notes.push('Committed the changes that were waiting in the brain.')
  }

  const head = git(root, ['rev-parse', '--verify', 'HEAD'])
  if (!head.ok) {
    // Nothing has ever been committed: there is no history to branch off, so
    // there is also nothing a reader could be looking at mid-dream.
    applyPlan(root, plan, at)
    result.committed = commitBrain(
      root,
      `dream: ${plan.demotions.length} demotion(s), ${plan.amendments.length} proposal(s)`,
      author,
    )
    result.demoted = plan.demotions.map((demotion) => demotion.cardId)
    result.proposed = plan.amendments.map((amendment) => amendment.id)
    result.plan = plan
    return result
  }
  if (existsSync(worktree)) rmSync(worktree, { recursive: true, force: true })
  const added = git(root, ['worktree', 'add', '-b', branch, worktree, 'HEAD'])
  if (!added.ok) {
    result.notes.push('Could not open a worktree for the dream; nothing was changed.')
    return result
  }

  let merged = false
  try {
    applyPlan(worktree, plan, at)
    commitBrain(
      worktree,
      `dream: ${plan.demotions.length} demotion(s), ${plan.amendments.length} proposal(s)`,
      author,
    )

    const merge = git(root, ['merge', '--ff-only', branch])
    if (!merge.ok) {
      git(root, ['merge', '--abort'])
      result.notes.push(
        'The brain changed while the dream was running, so nothing was applied. Dream again.',
      )
      result.notes.push(`The dream is kept on the branch "${branch}".`)
      return result
    }
    merged = true

    result.committed = true
    result.demoted = plan.demotions.map((demotion) => demotion.cardId)
    result.proposed = plan.amendments.map((amendment) => amendment.id)
    result.plan = plan
    return result
  } finally {
    git(root, ['worktree', 'remove', '--force', worktree])
    // The branch is only thrown away when its work reached the brain. A dream
    // that could not be applied is kept, so it can be looked at and merged by
    // hand instead of being lost.
    if (merged) git(root, ['branch', '-D', branch])
    if (existsSync(worktree)) rmSync(worktree, { recursive: true, force: true })
  }
}

/**
 * Apply a plan to a brain directory.
 *
 * The demotions change the state of a card, which changes the projection. The
 * amendments are written as proposal cards: they are *not* applied. A dream
 * may propose; only a human disposes.
 */
function applyPlan(root: string, plan: DreamPlan, at: Date): void {
  for (const demotion of plan.demotions) {
    const card = findCard(root, demotion.cardId)
    if (!card) continue
    writeCard(root, 'memory', { ...card, state: demotion.to })
  }

  const existing = new Set(listCards(root, 'proposal').map((card) => card.id))
  for (const amendment of plan.amendments) {
    if (existing.has(amendment.id)) continue
    const target = findCard(root, amendment.target)
    if (!target) continue
    draftAmendment(root, {
      id: amendment.id,
      target: amendment.target,
      patch: amendment.patch,
      type: amendment.type,
      title: amendment.title,
      aliases: amendment.aliases,
      body: amendment.body,
      verification: target.verification,
      rationale: amendment.rationale,
      source: dreamSource(target, at),
    })
  }

  buildIndex(root)
}

/** Find a card in the approved memories. */
function findCard(root: string, id: string): MemoryCard | undefined {
  return listCards(root, 'memory').find((card) => card.id === id)
}

/** Run git and report whether it worked. */
function git(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const stdout = execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return { ok: true, stdout }
  } catch {
    return { ok: false, stdout: '' }
  }
}
