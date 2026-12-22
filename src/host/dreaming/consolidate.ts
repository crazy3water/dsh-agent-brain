/**
 * The second layer of dreaming: what a model can see that the rules cannot.
 *
 * The deterministic pass (`pass.ts`) only knows four things: the clock, the
 * length of a body, the name of a card and the words two cards have in
 * common. That is enough to forget what is stale and to notice that two
 * memories carry the *same* name. It is not enough to notice that two
 * memories carry the *same idea*:
 *
 * > "the npm package is called dsh-agent-brain"
 * > "the name we publish under was changed to dsh-agent-brain"
 *
 * Two titles, one fact. The rules cannot see it, because they have no idea
 * what a fact is. A model can. So the second layer asks one: it shows it the
 * pairs the rules could not decide, and asks what it would do with them.
 *
 * The boundary is the same as everywhere else in this plugin: the model
 * *proposes*, a human *decides*. Everything the model writes lands in the
 * approval queue as a proposal card, exactly like a memory the model
 * proposed during a session. The model cannot change a memory; it can only
 * write a note about a memory, and the note waits.
 *
 * Nothing here touches the disk and nothing here calls a model. The module is
 * the part that can be tested without a brain and without a key.
 */
import { type CardType, type MemoryCard } from '../card'
import { type DreamAmendmentPlan, type DreamFindingKind, normalizeTitle } from './pass'

/**
 * What a model may say about a pair of memories.
 *
 * - `merge`      the two are the same thing; keep one, with both texts.
 * - `supersede`  one replaced the other; the newer text wins.
 * - `expand`     one is right but too bare; a fuller text is proposed.
 */
export type ConsolidationKind = 'merge' | 'supersede' | 'expand'

/** The kinds a consolidation finding can carry. */
export type ConsolidationFindingKind = Extract<DreamFindingKind, 'merge' | 'supersede' | 'expand'>

/** Two memories that might be about the same thing. */
export interface ConsolidationCandidate {
  /** The first memory of the pair. */
  left: MemoryCard
  /** The second memory of the pair. */
  right: MemoryCard
  /** How much the two look alike, from 0 to 1. */
  score: number
  /** Why they were put next to each other. */
  reason: string
}

/** What the model proposed. */
export interface ConsolidationProposal {
  /** What kind of change this is. */
  kind: ConsolidationKind
  /** The memory the proposal changes. */
  target: string
  /** The memory it is related to, when the model named one. */
  other?: string
  /** The title of the proposal card. */
  title: string
  /** The body the proposal would install. */
  body: string
  /** The aliases the proposal would install. */
  aliases?: string[]
  /** How the change could be checked. */
  verification?: string
  /** Why the model thinks this is worth doing. */
  rationale: string
}

/** What came back from the model. */
export interface ConsolidationResult {
  /** The proposals that passed every check. */
  proposals: ConsolidationProposal[]
  /** The reasons a proposal did not pass. */
  rejected: string[]
}

/** The knobs of the candidate search. */
export interface ConsolidationOptions {
  /** How alike two memories have to look. Defaults to 0.3. */
  minScore?: number
  /** How many pairs are shown to the model at most. Defaults to 8. */
  maxPairs?: number
}

/** How alike two memories have to look before the model is bothered. */
export const DEFAULT_MIN_SCORE = 0.3

/** How many pairs are shown to the model at most. */
export const DEFAULT_MAX_PAIRS = 8

/**
 * Words that say nothing.
 *
 * The list is short on purpose: a stop word that survives here is a pair the
 * model is asked about for no reason.
 */
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'not', 'but',
  'you', 'our', 'its', 'has', 'have', 'had', 'can', 'will', 'should', 'would', 'when', 'what',
  'they', 'them', 'their', 'there', 'then', 'than', 'into', 'out', 'about', 'over', 'after',
  'before', 'only', 'also', 'more', 'most', 'some', 'such', 'each', 'both',
])

/** Chinese bigrams that say nothing. */
const STOP_BIGRAMS = new Set([
  '因为', '所以', '我们', '这个', '那个', '如果', '可以', '一个', '没有', '就是', '已经', '还是',
  '不会', '它们', '他们', '这些', '那些', '就是', '不是', '什么', '然后', '而且', '但是',
])

/**
 * Break a text into the pieces two memories are compared by.
 *
 * English is compared by words, Chinese by overlapping pairs of characters —
 * a Chinese word is not separated by spaces, so the pairs are what overlap.
 * Both are stripped of the words that carry no meaning, so two memories that
 * merely both mention "the" are not mistaken for each other.
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = []
  for (const match of text.toLowerCase().matchAll(/[a-z][a-z0-9._-]{2,}/g)) {
    const word = match[0]
    if (STOP_WORDS.has(word)) continue
    tokens.push(word)
  }
  for (const run of text.toLowerCase().match(/[一-龥]+/g) ?? []) {
    if (run.length === 1) {
      tokens.push(run)
      continue
    }
    for (let index = 0; index + 1 < run.length; index += 1) {
      const bigram = run.slice(index, index + 2)
      if (STOP_BIGRAMS.has(bigram)) continue
      tokens.push(bigram)
    }
  }
  return tokens
}

/**
 * How alike two memories look.
 *
 * The score is the overlap of what they talk about, plus a little for two
 * signs that they are the same memory seen twice: a shared alias, or one
 * title inside the other.
 */
export function scorePair(left: MemoryCard, right: MemoryCard): ConsolidationCandidate | undefined {
  // A decision and a lesson are not two ways of saying the same thing.
  if (left.type !== right.type) return undefined
  // The same name is the deterministic pass's business. Asking the model
  // about it too would mean two proposals for one problem.
  if (normalizeTitle(left.title) === normalizeTitle(right.title)) return undefined

  const leftTokens = new Set(tokenize(`${left.title} ${left.body}`))
  const rightTokens = new Set(tokenize(`${right.title} ${right.body}`))
  if (leftTokens.size === 0 || rightTokens.size === 0) return undefined

  const shared: string[] = []
  for (const token of leftTokens) {
    if (rightTokens.has(token)) shared.push(token)
  }
  if (shared.length === 0) return undefined

  const union = new Set([...leftTokens, ...rightTokens]).size
  let score = shared.length / union
  const reasons: string[] = [`they talk about the same ${shared.slice(0, 3).join(', ')}`]

  const leftAliases = new Set(left.aliases.map((alias) => alias.trim().toLowerCase()))
  const sharedAlias = right.aliases.find((alias) => leftAliases.has(alias.trim().toLowerCase()))
  if (sharedAlias) {
    score += 0.25
    reasons.push(`both can be asked for as "${sharedAlias}"`)
  }

  const leftTitle = normalizeTitle(left.title)
  const rightTitle = normalizeTitle(right.title)
  if (leftTitle !== rightTitle && (leftTitle.includes(rightTitle) || rightTitle.includes(leftTitle))) {
    score += 0.15
    reasons.push('one title sits inside the other')
  }

  return { left, right, score: Math.min(1, score), reason: reasons.join('; ') }
}

/**
 * Pick the pairs the model should be asked about.
 *
 * The pairs are sorted by how alike they look, and only the best few are
 * kept: the model is expensive, and a night of dreaming should not turn into
 * a reading exercise.
 */
export function selectConsolidationCandidates(
  cards: MemoryCard[],
  options: ConsolidationOptions = {},
): ConsolidationCandidate[] {
  const minScore = options.minScore ?? DEFAULT_MIN_SCORE
  const maxPairs = options.maxPairs ?? DEFAULT_MAX_PAIRS
  const candidates: ConsolidationCandidate[] = []
  for (let left = 0; left < cards.length; left += 1) {
    for (let right = left + 1; right < cards.length; right += 1) {
      const candidate = scorePair(cards[left], cards[right])
      if (!candidate || candidate.score < minScore) continue
      candidates.push(candidate)
    }
  }
  candidates.sort(
    (a, b) => b.score - a.score || a.left.id.localeCompare(b.left.id) || a.right.id.localeCompare(b.right.id),
  )
  return candidates.slice(0, maxPairs)
}

/** The instructions the model is given. */
export const CONSOLIDATION_SYSTEM_PROMPT = `You are the dreaming pass of an AI agent's memory store.

You are given pairs of stored memories that look like they may be about the same thing. The rules that run before you could not decide, so they asked you.

You may only propose. You never decide: everything you write waits for a human to approve or reject it.

Rules:
- Propose only for pairs that really are about the same thing.
- "merge": they say the same thing in different words. target = the id of the memory that should survive, body = the merged text.
- "supersede": one of them replaced the other. target = the id of the memory that should change, body = the newer text.
- "expand": a memory is right but too bare. target = its id, body = the fuller text.
- Never propose a memory that is not in the input. Never change an id.
- Keep the body short: it is what the agent will read.
- If a pair is not worth a proposal, leave it out.
- If nothing is worth a proposal, answer with {"proposals": []}.

Answer with JSON only, in exactly this shape:
{"proposals":[{"kind":"merge|supersede|expand","target":"<id>","other":"<id>","title":"<short title>","body":"<the new body>","aliases":["..."],"verification":"<how to check it>","rationale":"<why, in one or two sentences>"}]}`

/**
 * Build the question the model is asked.
 *
 * Every memory in a pair is shown whole — title, aliases, body,
 * verification and where it came from — because the model can only judge
 * "are these the same thing" if it can read both.
 */
export function buildConsolidationPrompt(candidates: ConsolidationCandidate[]): {
  system: string
  user: string
} {
  const parts: string[] = []
  candidates.forEach((candidate, index) => {
    parts.push(`Pair ${index + 1} (why they were paired: ${candidate.reason}):`)
    parts.push(describeCard(candidate.left))
    parts.push(describeCard(candidate.right))
    parts.push('')
  })
  return {
    system: CONSOLIDATION_SYSTEM_PROMPT,
    user: `Here are the pairs:\n\n${parts.join('\n').trim()}\n`,
  }
}

/** Show one memory to the model. */
function describeCard(card: MemoryCard): string {
  const aliases = card.aliases.length > 0 ? card.aliases.join(', ') : '(none)'
  return [
    `  id: ${card.id}`,
    `  type: ${card.type}`,
    `  title: ${card.title}`,
    `  aliases: ${aliases}`,
    `  body: ${card.body}`,
    `  verification: ${card.verification || '(none)'}`,
    `  written: ${card.source.at || '(unknown)'}`,
    `  from session: ${card.source.session || '(unknown)'}`,
  ].join('\n')
}

/**
 * Read the model's answer.
 *
 * The model is not trusted with anything but text, so the answer is checked
 * against the pairs it was given: a proposal about a memory that was not on
 * the table is dropped, and so is a proposal that is not one of the three
 * kinds. Whatever is dropped is reported, because a night where the model
 * said nonsense should leave a trace and not a silence.
 */
export function parseConsolidationReply(
  text: string,
  candidates: ConsolidationCandidate[],
): ConsolidationResult {
  const proposals: ConsolidationProposal[] = []
  const rejected: string[] = []

  const json = extractJson(text)
  if (!json) {
    rejected.push('the answer was not JSON at all')
    return { proposals, rejected }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (error) {
    rejected.push(`the answer was not valid JSON: ${(error as Error)?.message ?? String(error)}`)
    return { proposals, rejected }
  }

  const raw = (parsed as { proposals?: unknown })?.proposals
  if (!Array.isArray(raw)) {
    rejected.push('the answer had no "proposals" array')
    return { proposals, rejected }
  }

  const known = new Set<string>()
  for (const candidate of candidates) {
    known.add(candidate.left.id)
    known.add(candidate.right.id)
  }

  raw.forEach((entry, index) => {
    const problem = validateProposal(entry, known)
    if (typeof problem === 'string') {
      rejected.push(`proposal ${index + 1} was dropped: ${problem}`)
      return
    }
    proposals.push(problem)
  })

  return { proposals, rejected }
}

/**
 * Check one proposal from the model.
 *
 * Returns the proposal when it is sound, and the reason it is not when it is
 * not.
 */
function validateProposal(entry: unknown, known: Set<string>): ConsolidationProposal | string {
  if (typeof entry !== 'object' || entry === null) return 'it was not an object'
  const raw = entry as Record<string, unknown>

  const kind = raw.kind
  if (kind !== 'merge' && kind !== 'supersede' && kind !== 'expand') {
    return `its kind was ${JSON.stringify(kind)}`
  }

  const target = raw.target
  if (typeof target !== 'string' || !known.has(target)) {
    return `its target ${JSON.stringify(target)} was not one of the memories on the table`
  }

  let other: string | undefined
  if (raw.other !== undefined) {
    const reference = raw.other
    if (typeof reference !== 'string' || !known.has(reference)) {
      return `it referred to ${JSON.stringify(raw.other)}, which was not on the table`
    }
    if (reference === target) return 'it pointed at the same memory twice'
    other = reference
  }

  const title = readText(raw.title, 120)
  if (!title) return 'it had no title'
  const body = readText(raw.body, 2000)
  if (!body) return 'it had no body'
  const rationale = readText(raw.rationale, 600)
  if (!rationale) return 'it did not say why'

  const aliases = readAliases(raw.aliases)
  const verification = raw.verification === undefined ? undefined : readText(raw.verification, 300)

  return { kind, target, ...(other ? { other } : {}), title, body, ...(aliases ? { aliases } : {}), ...(verification ? { verification } : {}), rationale }
}

/** Read a field that has to be text, and cut it to a length. */
function readText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

/** Read a list of aliases, keeping only the ones that make sense. */
function readAliases(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const aliases: string[] = []
  for (const entry of value) {
    const alias = readText(entry, 40)
    if (!alias) continue
    if (aliases.some((known) => known.toLowerCase() === alias.toLowerCase())) continue
    aliases.push(alias)
    if (aliases.length >= 3) break
  }
  return aliases.length > 0 ? aliases : undefined
}

/**
 * Find the JSON in an answer.
 *
 * Models wrap their JSON in fences, or say something before it, or say
 * something after it. The object is looked for rather than the whole answer
 * being parsed, so a friendly sentence around it does not cost the night.
 */
function extractJson(text: string): string | undefined {
  const trimmed = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1] : trimmed
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  return body.slice(start, end + 1)
}

/**
 * Turn what the model said into amendments.
 *
 * The amendments are the same kind of thing the deterministic pass produces:
 * a change that is drafted as a proposal and waits for a human. The model
 * never edits a memory; it writes a note about one.
 */
export function consolidationAmendments(
  result: ConsolidationResult,
  candidates: ConsolidationCandidate[],
  at: Date = new Date(),
): DreamAmendmentPlan[] {
  const byId = new Map<string, MemoryCard>()
  for (const candidate of candidates) {
    byId.set(candidate.left.id, candidate.left)
    byId.set(candidate.right.id, candidate.right)
  }

  const used = new Set<string>()
  const amendments: DreamAmendmentPlan[] = []
  for (const proposal of result.proposals) {
    const target = byId.get(proposal.target)
    if (!target) continue
    const other = proposal.other ? byId.get(proposal.other) : undefined

    const aliases = mergeAliases(target.aliases, proposal.aliases, other?.aliases)
    const patch: { title?: string; aliases?: string[]; body?: string; verification?: string } = {
      body: proposal.body,
    }
    if (aliases) patch.aliases = aliases
    if (proposal.verification) patch.verification = proposal.verification

    let id = amendmentId(at, target.id, proposal.kind)
    let suffix = 2
    while (used.has(id)) {
      id = `${amendmentId(at, target.id, proposal.kind)}-${suffix}`
      suffix += 1
    }
    used.add(id)

    amendments.push({
      id,
      target: target.id,
      kind: proposal.kind,
      patch,
      type: target.type as CardType,
      title: proposal.title,
      aliases: proposal.aliases ?? [target.title, proposal.kind].slice(0, 3),
      body: proposal.body,
      rationale:
        `The dreaming model read "${target.title}"${other ? ` and "${other.title}"` : ''} and proposed ` +
        `a ${proposal.kind}: ${proposal.rationale} Approve to let it through; reject to keep the memory as it is.`,
    })
  }
  return amendments
}

/** Put the aliases of a proposal together with the ones the memory has. */
function mergeAliases(
  own: string[],
  proposed: string[] | undefined,
  other: string[] | undefined,
): string[] | undefined {
  const merged: string[] = []
  const push = (alias: string | undefined): void => {
    if (!alias) return
    const trimmed = alias.trim()
    if (!trimmed || trimmed.length > 40) return
    if (merged.some((known) => known.toLowerCase() === trimmed.toLowerCase())) return
    merged.push(trimmed)
  }
  for (const alias of own) push(alias)
  for (const alias of proposed ?? []) push(alias)
  // The other memory's aliases are worth keeping: if the two are merged, the
  // words people used for the old one should still find the new one.
  for (const alias of other ?? []) push(alias)
  return merged.length > 0 ? merged.slice(0, 5) : undefined
}

/** The id of an amendment proposal. */
function amendmentId(at: Date, target: string, kind: string): string {
  const month = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`
  const slug = target
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return `${month}-amend-${slug}-${kind}`
}
