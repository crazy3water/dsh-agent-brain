/**
 * The hippocampus: where a brain's memories live on disk.
 *
 * Inside a brain directory:
 *
 *   INDEX.md      the projection — a short list of clues, rebuilt automatically
 *   memory/       the approved cards
 *   proposals/    the cards the model proposed and the user has not ruled on
 *
 * The split is the contract: a proposal is not a memory until a human says
 * so. The proposal is written by the model, kept in `proposals/`, and only
 * moves to `memory/` when it is approved — one git commit per decision, so
 * the history of a brain reads as the history of what it learned and who
 * allowed it.
 *
 * The projection (`INDEX.md`) is derived: it is rebuilt from the cards
 * whenever they change. A projection that is edited by hand is a projection
 * that lies.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type CardPatch,
  type CardSource,
  type CardState,
  type CardType,
  type MemoryCard,
  applyPatch,
  cardSummary,
  parseCard,
  serializeCard,
} from './card'
import { CardError } from './card-error'

/** The directory that holds the approved cards. */
export const MEMORY_DIR = 'memory'

/** The directory that holds the cards waiting for a decision. */
export const PROPOSALS_DIR = 'proposals'

/** The name of the projection file. */
export const INDEX_FILE = 'INDEX.md'

/** Which half of the hippocampus a card is in. */
export type CardKind = 'memory' | 'proposal'

/** Absolute path of the approved-card directory. */
export function memoryDir(root: string): string {
  return join(root, MEMORY_DIR)
}

/** Absolute path of the proposal directory. */
export function proposalsDir(root: string): string {
  return join(root, PROPOSALS_DIR)
}

/** Absolute path of the projection file. */
export function indexPath(root: string): string {
  return join(root, INDEX_FILE)
}

/** Absolute path of one card file. */
export function cardPath(root: string, kind: CardKind, id: string): string {
  return join(kind === 'memory' ? memoryDir(root) : proposalsDir(root), `${id}.md`)
}

/**
 * List the cards of one half of the hippocampus.
 *
 * A card that cannot be parsed is skipped rather than fatal: one broken file
 * must not take the whole brain's memory away.
 */
export function listCards(root: string, kind: CardKind): MemoryCard[] {
  const directory = kind === 'memory' ? memoryDir(root) : proposalsDir(root)
  if (!existsSync(directory)) return []
  const cards: MemoryCard[] = []
  for (const entry of readdirSync(directory)) {
    if (!entry.endsWith('.md')) continue
    try {
      cards.push(parseCard(readFileSync(join(directory, entry), 'utf8')))
    } catch {
      // A card that cannot be read is skipped: the rest of the brain survives.
    }
  }
  return cards.sort((left, right) => left.id.localeCompare(right.id))
}

/** Read one card, or `undefined` when it is not there. */
export function readCard(root: string, kind: CardKind, id: string): MemoryCard | undefined {
  const path = cardPath(root, kind, id)
  if (!existsSync(path)) return undefined
  try {
    return parseCard(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** Write one card. */
export function writeCard(root: string, kind: CardKind, card: MemoryCard): void {
  const directory = kind === 'memory' ? memoryDir(root) : proposalsDir(root)
  mkdirSync(directory, { recursive: true })
  writeFileSync(cardPath(root, kind, card.id), serializeCard(card), 'utf8')
}

/** Remove one card file. */
export function removeCard(root: string, kind: CardKind, id: string): boolean {
  const path = cardPath(root, kind, id)
  if (!existsSync(path)) return false
  rmSync(path)
  return true
}

/**
 * Rebuild the projection from the approved cards.
 *
 * The projection is a list of clues, not a list of memories: one line per
 * card, with more detail for the cards that are used more. It is what the
 * model sees, so it is what has to stay short.
 */
export function buildIndex(root: string): string {
  const lines = projectionLines(root)
  const header = [
    '# Index / 索引',
    '',
    '<!-- Rebuilt by dsh-agent-brain. Every change to the memories rebuilds this file; edits by hand are lost. -->',
    '',
  ]
  const content = `${header.join('\n')}${lines.join('\n')}${lines.length ? '\n' : ''}`
  writeFileSync(indexPath(root), content, 'utf8')
  return content
}

/**
 * The projection of a brain's memories: one line per memory.
 *
 * This is the list the model sees. It is rebuilt from the memory files rather
 * than read from `INDEX.md`, so a hand-edited index cannot lie to the model.
 * The order is by heat first: what the brain used lately comes first, so the
 * line closest to the top is the one most likely to matter.
 */
export function projectionLines(root: string): string[] {
  return listCards(root, 'memory')
    .sort((left, right) => heatRank(left.state) - heatRank(right.state))
    .map((card) => indexLine(card))
}

/** The order of the states in the projection: the hotter, the earlier. */
function heatRank(state: CardState): number {
  if (state === 'hot') return 0
  if (state === 'warm') return 1
  return 2
}

/**
 * One line of the projection, shaped by the card's state.
 *
 * The projection degrades instead of disappearing: a cold card keeps its id
 * and its title and nothing else, a warm card keeps the aliases it will be
 * found by, and a hot card keeps the one sentence of its body as well. The
 * id never goes, because a card that cannot be addressed cannot be fetched.
 *
 * The aliases are the *asking words* — the words a future question will use.
 * A projection that hid them would make the memory unfindable by exactly the
 * question it was kept for. Heat decides the order of the lines, not just
 * their length: what the brain used lately comes first.
 */
function indexLine(card: MemoryCard): string {
  if (card.state === 'cold') {
    return `- [${card.type}] ${card.id} — ${card.title}`
  }
  const aliases = card.aliases.length ? ` — aliases: ${card.aliases.join(', ')}` : ''
  if (card.state === 'warm') {
    return `- [${card.type}] ${card.id} — ${card.title}${aliases}`
  }
  const summary = cardSummary(card.body)
  return `- [${card.type}] ${card.id} — ${card.title}${aliases} — ${summary}`
}

/**
 * Approve a proposal: it becomes a memory.
 *
 * The card moves from `proposals/` to `memory/`, the projection is rebuilt
 * and the decision is one git commit.
 *
 * An *amendment* is the other kind of proposal: it names the card it changes
 * and the fields it wants to change. Approving it does not create a memory, it
 * rewrites one — the source, the state and the recall history of the card stay
 * exactly as they were, because where a memory came from and how it was used
 * are facts, not opinions.
 */
export function approveProposal(
  root: string,
  id: string,
  options: { author?: string; at?: string } = {},
): MemoryCard {
  const card = readCard(root, 'proposal', id)
  if (!card) {
    throw new CardError('card/not-found', `There is no proposal "${id}".`)
  }
  const approvedAt = options.at ?? new Date().toISOString()

  if (card.patchTarget) {
    const target = readCard(root, 'memory', card.patchTarget)
    if (!target) {
      throw new CardError(
        'card/not-found',
        `There is no memory "${card.patchTarget}" to amend.`,
      )
    }
    // The amended card keeps the source, the state and the recall history of
    // the memory it amends; the wording is new, so it is new from now on.
    const amended = { ...applyPatch(target, card.patch ?? {}), approvedAt }
    writeCard(root, 'memory', amended)
    removeCard(root, 'proposal', id)
    buildIndex(root)
    commitBrain(root, `memory: amend ${target.id} (${id})`, options.author)
    return amended
  }

  const approved: MemoryCard = {
    ...card,
    state: card.state === 'cold' ? 'warm' : card.state,
    approvedAt,
  }
  writeCard(root, 'memory', approved)
  removeCard(root, 'proposal', id)
  buildIndex(root)
  commitBrain(root, `memory: approve ${id}`, options.author)
  return approved
}

/**
 * Draft an amendment: a proposal that changes an existing card.
 *
 * The dreaming pass writes these. They are not memories and they are not
 * applied on their own — they land in the same approval queue as everything
 * else, because a machine rewriting a memory is exactly the thing the user
 * has to rule on.
 */
export function draftAmendment(
  root: string,
  input: {
    id: string
    target: string
    patch: CardPatch
    type: CardType
    title: string
    aliases: string[]
    body: string
    verification: string
    rationale: string
    source: CardSource
  },
): MemoryCard {
  const proposal: MemoryCard = {
    id: input.id,
    type: input.type,
    title: input.title,
    aliases: input.aliases,
    source: input.source,
    verification: input.verification,
    rationale: input.rationale,
    state: 'cold',
    lastRecalledAt: '',
    body: input.body,
    patch: input.patch,
    patchTarget: input.target,
  }
  writeCard(root, 'proposal', proposal)
  return proposal
}

/**
 * Reject a proposal: it stays as history, with the reason attached.
 *
 * A rejected proposal is kept, not deleted: the user has to be able to see
 * what the model wanted to remember and why it was not allowed to.
 */
export function rejectProposal(
  root: string,
  id: string,
  reason: string,
  options: { author?: string } = {},
): MemoryCard {
  const card = readCard(root, 'proposal', id)
  if (!card) {
    throw new CardError('card/not-found', `There is no proposal "${id}".`)
  }
  const rejected: MemoryCard = { ...card, rationale: `${card.rationale}\n\nRejected: ${reason}` }
  writeCard(root, 'proposal', rejected)
  commitBrain(root, `memory: reject ${id}`, options.author)
  return rejected
}

/** Change the state of a card — the projection follows. */
export function setCardState(
  root: string,
  id: string,
  state: CardState,
  options: { author?: string } = {},
): MemoryCard {
  const card = readCard(root, 'memory', id)
  if (!card) {
    throw new CardError('card/not-found', `There is no memory "${id}".`)
  }
  const updated: MemoryCard = { ...card, state }
  writeCard(root, 'memory', updated)
  buildIndex(root)
  commitBrain(root, `memory: state ${id} → ${state}`, options.author)
  return updated
}

/**
 * Mark a memory as recalled.
 *
 * A memory that was used is a memory that was worth keeping: it goes hot, and
 * the moment it was used is written down, so that the forgetting pass can tell
 * a memory nobody ever needed from a memory that was needed once.
 */
export function recallCard(
  root: string,
  id: string,
  at: string,
  options: { author?: string } = {},
): MemoryCard {
  const card = readCard(root, 'memory', id)
  if (!card) {
    throw new CardError('card/not-found', `There is no memory "${id}".`)
  }
  const updated: MemoryCard = { ...card, state: 'hot', lastRecalledAt: at }
  writeCard(root, 'memory', updated)
  buildIndex(root)
  commitBrain(root, `memory: recall ${id}`, options.author)
  return updated
}

/**
 * Record a commit in the brain's own history. *
 * The author is recorded, because a brain's history says who decided what:
 * a human approving a memory and the dreaming pass promoting a card are
 * different events and should not look alike.
 */
export function commitBrain(root: string, message: string, author?: string): boolean {
  const name = author ?? 'human'
  try {
    execFileSync('git', ['-C', root, 'add', '-A'], { stdio: 'ignore' })
    execFileSync(
      'git',
      [
        '-C',
        root,
        '-c',
        `user.name=${name}`,
        '-c',
        `user.email=${name}@dsh-agent-brain.local`,
        'commit',
        '-q',
        '-m',
        message,
      ],
      { stdio: 'ignore' },
    )
    return true
  } catch {
    // Nothing to commit, or no repository: the files are still on disk.
    return false
  }
}
