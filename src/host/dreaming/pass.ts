/**
 * The dreaming pass: what a brain does to its own memories while nobody is
 * looking.
 *
 * The pass is *deterministic*. It does not call a model and it does not guess:
 * it applies four fixed rules to the cards on disk and produces a plan. That
 * matters for two reasons.
 *
 * First, trust. A system that rewrites its own memory with a model in the loop
 * is a system that can rewrite your memory with a model in the loop. Here the
 * model never touches the memories by itself: the pass only ever *proposes*
 * changes, and the proposals land in the same approval queue a human has to
 * rule on. The only thing the pass does on its own is demote a card out of the
 * projection — and a demoted card is not lost, it is still there, still
 * addressable, still in the git history. It is just no longer shouting.
 *
 * Second, reproducibility. The same memories and the same clock produce the
 * same plan. A dream you cannot repeat is not a dream, it is a rumour.
 *
 * The four rules:
 *
 * - **stale**      a memory nobody used for a long time stops being in the
 *                  projection, and starts being cold.
 * - **conflict**   two memories that say different things under the same name
 *                  are proposed for a merge: the newer one wins, unless the
 *                  user says otherwise.
 * - **oversized**  a memory that grew too long is proposed for compression:
 *                  the body shrinks to its first sentence, the pointer to the
 *                  original conversation stays.
 * - **alias-gap**  a memory that cannot be asked for by name is proposed for
 *                  more aliases.
 */
import {
  type CardPatch,
  type CardSource,
  type CardState,
  type CardType,
  type MemoryCard,
  cardSummary,
} from '../card'
import { listCards } from '../cards'

/**
 * What a dreaming pass found.
 *
 * The first four are decided by the rules. The last three are decided by the
 * model, in the second layer of the dream (`consolidate.ts`): they say what
 * the model thought of two memories that the rules could not place.
 */
export type DreamFindingKind =
  | 'stale'
  | 'conflict'
  | 'oversized'
  | 'alias-gap'
  | 'merge'
  | 'supersede'
  | 'expand'

/** One thing the pass noticed. */
export interface DreamFinding {
  kind: DreamFindingKind
  cardId: string
  detail: string
}

/** A card the pass wants to take out of the projection. */
export interface DreamDemotion {
  cardId: string
  from: CardState
  to: CardState
  reason: string
}

/** A change the pass wants a human to rule on. */
export interface DreamAmendmentPlan {
  /** The id the proposal card will carry. */
  id: string
  /** The card this amendment changes. */
  target: string
  /** The fields it wants to change. */
  patch: CardPatch
  /** Why the pass wants this change. */
  rationale: string
  /** Which rule asked for it. */
  kind: DreamFindingKind
  /** The title of the proposal card. */
  title: string
  /** The aliases of the proposal card. */
  aliases: string[]
  /** The body of the proposal card — what the change would look like. */
  body: string
  /** The type the proposal card carries. */
  type: CardType
}

/** What the pass would do. */
export interface DreamPlan {
  /** The cards the pass would take out of the projection. */
  demotions: DreamDemotion[]
  /** The amendments the pass would propose. */
  amendments: DreamAmendmentPlan[]
  /** Everything the pass noticed, including what it will not act on. */
  findings: DreamFinding[]
}

/** The knobs of the pass. */
export interface DreamOptions {
  /** The clock. Defaults to now. */
  now?: Date
  /** After how many days without a recall a memory goes cold. Defaults to 30. */
  staleAfterDays?: number
  /** Above how many characters a body is too long. Defaults to 600. */
  oversizedAfterChars?: number
}

/** How long a memory may sit unused before it is stale. */
export const DEFAULT_STALE_AFTER_DAYS = 30

/** How long a body may be before it is oversized. */
export const DEFAULT_OVERSIZED_AFTER_CHARS = 600

/**
 * Plan a dreaming pass over one brain.
 *
 * The pass only reads. Writing is the runner's job, and the runner does it in
 * a worktree, so the live brain is never half-dreamed.
 */
export function planDreaming(root: string, options: DreamOptions = {}): DreamPlan {
  const now = options.now ?? new Date()
  const staleAfterDays = options.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS
  const oversizedAfterChars = options.oversizedAfterChars ?? DEFAULT_OVERSIZED_AFTER_CHARS

  const cards = listCards(root, 'memory')
  const findings: DreamFinding[] = []
  const demotions: DreamDemotion[] = []
  const amendments: DreamAmendmentPlan[] = []

  // Stale: a memory nobody used for a long time stops being in the projection.
  for (const card of cards) {
    if (card.state === 'cold') continue
    const reference = referenceTime(card, now)
    if (reference === undefined) continue
    const ageDays = (now.getTime() - reference.getTime()) / 86_400_000
    if (ageDays < staleAfterDays) continue
    demotions.push({
      cardId: card.id,
      from: card.state,
      to: 'cold',
      reason: `Not recalled for ${Math.floor(ageDays)} days.`,
    })
    findings.push({
      kind: 'stale',
      cardId: card.id,
      detail: `Not recalled for ${Math.floor(ageDays)} days — moving out of the projection.`,
    })
  }

  // Conflict: two memories of the same kind under the same name.
  for (const conflict of findConflicts(cards)) {
    amendments.push(conflict)
    findings.push({
      kind: 'conflict',
      cardId: conflict.target,
      detail: conflict.rationale,
    })
  }

  // Oversized: a body that grew too long to be read.
  for (const card of cards) {
    if (card.body.length <= oversizedAfterChars) continue
    const summary = cardSummary(card.body)
    const pointer = `${card.source.session}#${card.source.messages.join('-')}`
    const body = `${summary}\n\n(The full text is in the git history and in session ${pointer}.)`
    const id = makeAmendmentId(now, card.id, 'size')
    amendments.push({
      id,
      target: card.id,
      kind: 'oversized',
      patch: { body },
      type: card.type,
      title: `Compress "${card.title}"`,
      aliases: [card.title, 'compression', 'shorter body'],
      body,
      rationale:
        `The body of "${card.title}" is ${card.body.length} characters. The projection only ever showed its first ` +
        `sentence, so the rest was paid for in reading and never shown. Approve to keep the first sentence and the ` +
        `pointer to the original conversation; reject to keep the long body.`,
    })
    findings.push({
      kind: 'oversized',
      cardId: card.id,
      detail: `Body is ${card.body.length} characters — proposing a compressed body.`,
    })
  }

  // Alias-gap: a memory that cannot be asked for by name.
  for (const card of cards) {
    if (card.aliases.length >= 2) continue
    const candidates = aliasCandidates(card)
    if (candidates.length + card.aliases.length < 2) {
      findings.push({
        kind: 'alias-gap',
        cardId: card.id,
        detail: 'Fewer than two aliases and nothing obvious to add — needs a human.',
      })
      continue
    }
    const merged = [...card.aliases, ...candidates].slice(0, 3)
    const id = makeAmendmentId(now, card.id, 'alias')
    amendments.push({
      id,
      target: card.id,
      kind: 'alias-gap',
      patch: { aliases: merged },
      type: card.type,
      title: `Give "${card.title}" more ways to be found`,
      aliases: ['alias gap', 'findability', card.title].slice(0, 3),
      body: `Aliases for "${card.title}": ${merged.join(', ')}`,
      rationale:
        `A memory with fewer than two aliases can be fetched by id but not by the words a future question will ` +
        `use. Approve to add ${merged.length - card.aliases.length} alias(es) taken from its own title and text; ` +
        `reject to leave it as it is.`,
    })
    findings.push({
      kind: 'alias-gap',
      cardId: card.id,
      detail: `Only ${card.aliases.length} alias(es) — proposing more.`,
    })
  }

  return { demotions, amendments, findings }
}

/**
 * Find pairs of memories that contradict each other under the same name.
 *
 * The newer one wins, because a decision that was taken again later is the
 * decision that is in force. The older one is amended rather than deleted: if
 * the user rejects the amendment, both memories stay, and the git history
 * keeps both bodies either way.
 */
function findConflicts(cards: MemoryCard[]): DreamAmendmentPlan[] {
  const plans: DreamAmendmentPlan[] = []
  const byName = new Map<string, MemoryCard[]>()
  for (const card of cards) {
    const key = `${card.type}:${normalizeTitle(card.title)}`
    if (!byName.has(key)) byName.set(key, [])
    byName.get(key)!.push(card)
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue
    const ordered = [...group].sort((left, right) => timeOf(left.source.at) - timeOf(right.source.at))
    const older = ordered[0]
    const newer = ordered[ordered.length - 1]
    if (older.id === newer.id) continue
    const now = timeOf(newer.source.at)
    plans.push({
      id: makeAmendmentId(new Date(now), older.id, 'conflict'),
      target: older.id,
      kind: 'conflict',
      patch: { body: newer.body, verification: newer.verification },
      type: older.type,
      title: `"${older.title}" and "${newer.title}" disagree`,
      aliases: ['conflict', 'contradiction', older.title].slice(0, 3),
      body: newer.body,
      rationale:
        `"${older.title}" (${older.id}) and "${newer.title}" (${newer.id}) are both ${older.type}s under the same ` +
        `name, but they do not say the same thing. Approve to let the newer one (${newer.id}) replace the older ` +
        `body; reject to keep both as they are. Neither body is ever deleted — both stay in the git history.`,
    })
  }
  return plans
}

/**
 * When a memory was last touched.
 *
 * A recall is a touch. So is the moment it was derived. A memory that was
 * never recalled is measured from the moment it was written, because that is
 * the only moment we know about.
 */
function referenceTime(card: MemoryCard, now: Date): Date | undefined {
  const stamp = card.lastRecalledAt || card.source.at
  if (!stamp) return undefined
  const parsed = new Date(stamp)
  if (Number.isNaN(parsed.getTime())) return undefined
  if (parsed.getTime() > now.getTime()) return undefined
  return parsed
}

/** Candidate aliases for a card that has too few. */
function aliasCandidates(card: MemoryCard): string[] {
  const existing = new Set(card.aliases.map((alias) => alias.toLowerCase()))
  const candidates: string[] = []
  const push = (value: string): void => {
    const trimmed = value.trim()
    if (!trimmed || trimmed.length > 40) return
    if (existing.has(trimmed.toLowerCase())) return
    if (candidates.some((candidate) => candidate.toLowerCase() === trimmed.toLowerCase())) return
    candidates.push(trimmed)
  }
  push(card.title)
  push(cardSummary(card.body))
  for (const word of keywords(`${card.title} ${card.body}`)) push(word)
  return candidates.slice(0, 3)
}

/** The words of a text that could be used to ask for it. */
export function keywords(text: string): string[] {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'not', 'but',
    'you', 'our', 'its', 'has', 'have', 'had', 'can', 'will', 'should', 'would', 'when', 'what',
    'they', 'them', 'their', 'there', 'then', 'than', 'into', 'out', 'about', 'over', 'after',
    'before', 'only', 'also', 'more', 'most', 'some', 'such', 'each', 'both', '因为', '所以',
    '我们', '这个', '那个', '如果', '可以', '一个', '没有', '就是', '已经', '还是', '不会',
  ])
  const counts = new Map<string, number>()
  for (const match of text.toLowerCase().matchAll(/[a-z][a-z0-9._-]{2,}/g)) {
    const word = match[0]
    if (stop.has(word)) continue
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((left, right) => (right[1] - left[1]) || left[0].localeCompare(right[0]))
    .map(([word]) => word)
}

/** The name of a card, without the punctuation and the case that hide a clash. */
export function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9一-龥]+/g, '').trim()
}

/** The time of a timestamp, or 0 when it cannot be read. */
function timeOf(stamp: string): number {
  const parsed = new Date(stamp)
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime()
}

/**
 * The id of an amendment proposal.
 *
 * The id says what it is and which card it is about, so the approval queue
 * reads like a list of questions rather than a list of hashes.
 */
export function makeAmendmentId(at: Date, target: string, kind: string): string {
  const month = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`
  const slug = target
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return `${month}-amend-${slug}-${kind}`
}

/** The source a proposal card carries. */
export function dreamSource(card: MemoryCard, at: Date): CardSource {
  return {
    session: card.source.session,
    messages: card.source.messages,
    at: at.toISOString(),
  }
}
