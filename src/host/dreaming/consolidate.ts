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
    for (const bigram of chineseBigrams(run)) tokens.push(bigram)
  }
  return tokens
}

/**
 * The pairs of Chinese characters a text is made of.
 *
 * A Chinese word is not separated by spaces, so the pairs of characters that
 * overlap are what two texts can be compared by. The pairs that say nothing
 * are dropped, the same way the English words that say nothing are.
 */
function chineseBigrams(text: string): string[] {
  const bigrams: string[] = []
  for (const run of text.toLowerCase().match(/[一-龥]+/g) ?? []) {
    if (run.length < 2) continue
    for (let index = 0; index + 1 < run.length; index += 1) {
      const bigram = run.slice(index, index + 2)
      if (STOP_BIGRAMS.has(bigram)) continue
      bigrams.push(bigram)
    }
  }
  return bigrams
}

/**
 * How many distinctive terms a card needs before it is worth measuring.
 *
 * A short sentence has almost nothing to lose, and the keeping of a single
 * term is noise rather than a measurement. Cards below this line are left
 * alone: the rules say what they can, not what they cannot.
 */
const MIN_TERMS_TO_CHECK = 3

/**
 * How much of a card's own words a rewritten text has to keep.
 *
 * Half. A rephrasing is allowed — "the published name was changed" and "the
 * name we publish under" say the same thing, and a check that could tell them
 * apart would need a dictionary of English and would be wrong anyway. What
 * the bar catches is a text that keeps less than half of what only one of
 * the two memories said: the merge that is really a deletion.
 */
const MIN_COVERAGE = 0.5

/**
 * How long a rewritten text may be, compared with what it came from.
 *
 * A text that keeps everything it should keep *and* runs to half again the
 * length has not merged two memories — it has written a third one, and the
 * third one is the model's own, with no source behind it.
 */
const MAX_LENGTH_SHARE = 1.5

/**
 * How long an expansion may be, compared with the memory it expands.
 *
 * An expansion is allowed to be fuller than the memory it expands. It is not
 * allowed to be a different memory, so it gets a looser upper bar than a
 * merge does and the same lower bar.
 */
const EXPAND_MAX_LENGTH_SHARE = 2

/**
 * How much of a card's own words a correction has to keep.
 *
 * Far below `MIN_COVERAGE`, and deliberately so. A correction is *meant* to
 * change the facts it names: "we run on Node 22" becomes "we run on Node 24",
 * and the old number is gone by design. Held to the bar a merge is held to, a
 * correction would be rejected for doing the only thing it was asked to do.
 *
 * So the question it has to answer is a smaller one. A correction may change
 * every fact it names, but it must still be about the same thing, and a
 * little overlap in the words the card used is enough to show that it is. A
 * correction that shares nothing with the card is not a correction of it; it
 * is a different memory wearing the card's name.
 */
export const SUPERSEDE_MIN_COVERAGE = 0.15

/** A number, a version or a date: `2`, `2.0`, `1.2.3`, `2026-12-01`. */
const NUMBER_PATTERN = /\d+(?:[.\-]\d+)*/g

/** A latin word or an identifier: `pnpm`, `TypeScript`, `BRAIN.md`, `dsh-agent-brain`. */
const WORD_PATTERN = /[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*/g

/**
 * A latin word that names a thing: `TypeScript`, `GitHub`, `NPM`.
 *
 * The shape is the whole test: an upper case letter *inside* the word, or a
 * word written in capitals all the way through. Ordinary English in the
 * middle of a sentence is lower case, so a capital in the middle of a
 * sentence is a name and not a word — and a word that opens a sentence is
 * left alone, because "The package" is not a name. This is a way of telling
 * names from words that needs no dictionary of the user's language — which
 * matters, because the memories in this brain are written in Chinese as
 * often as in English, and no English word list can tell a Chinese sentence
 * from an invented one.
 */
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/

/**
 * A latin word that contains a separator, and so names a file, a package or
 * a path: `BRAIN.md`, `dsh-agent-brain`, `node_modules`.
 */
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)+$/

/**
 * The words of a text that carry a fact.
 *
 * Not every word: the words that say nothing are dropped, the way
 * `tokenize()` drops them. What is left are the numbers, the names and the
 * pairs of Chinese characters that overlap — the parts a proposal has to
 * keep, and the parts it may not invent.
 *
 * A compound name is kept whole *and* in its parts: `BRAIN.md` is `brain`,
 * `md` and `brain.md`, so a body that keeps only `BRAIN.md` cannot be said
 * to have lost the fact.
 */
export function salientTokens(text: string): string[] {
  const tokens = new Set<string>()
  for (const match of text.matchAll(NUMBER_PATTERN)) {
    tokens.add(match[0].toLowerCase())
  }
  for (const match of text.matchAll(WORD_PATTERN)) {
    const word = match[0]
    const lower = word.toLowerCase()
    if (STOP_WORDS.has(lower)) continue
    const parts = lower.split(/[._-]/)
    if (parts.length > 1) {
      for (const part of parts) {
        if (part.length < 2 || STOP_WORDS.has(part)) continue
        tokens.add(part)
      }
      if (lower.length >= 3) tokens.add(lower)
      continue
    }
    if (lower.length >= 3) tokens.add(lower)
  }
  for (const bigram of chineseBigrams(text)) tokens.add(bigram)
  return [...tokens]
}

/**
 * The tokens of a text that name something.
 *
 * A number, a version, a package name, a file name: the parts of a text
 * that say *which* thing rather than *how* it is said. Ordinary English is
 * not part of this set — a rephrasing may use new ordinary words, it may not
 * bring a new name.
 *
 * So a name is a word that is written with a capital in the middle of it
 * (`TypeScript`, `GitHub`) or in capitals all the way through (`NPM`), and a
 * file or package is a word that carries a separator (`BRAIN.md`,
 * `dsh-agent-brain`). A word that only opens a sentence is not a name:
 * "The package" is not a fact about a package.
 */
export function factTokens(text: string): string[] {
  const facts = new Set<string>()
  for (const match of text.matchAll(NUMBER_PATTERN)) {
    facts.add(match[0].toLowerCase())
  }
  for (const match of text.matchAll(WORD_PATTERN)) {
    const word = match[0]
    const lower = word.toLowerCase()
    if (STOP_WORDS.has(lower)) continue
    if (IDENTIFIER_PATTERN.test(word)) {
      if (lower.length >= 3) facts.add(lower)
      continue
    }
    if (!NAME_PATTERN.test(word) || !isName(word)) continue
    if (lower.length >= 3) facts.add(lower)
  }
  return [...facts]
}

/**
 * Whether a word is written like the name of a thing.
 *
 * A capital in the middle of the word (`TypeScript`, `GitHub`), or the whole
 * word in capitals (`NPM`). The test needs no dictionary of English, which
 * matters because the memories in this brain are written in Chinese as often
 * as in English, and no English word list could tell a Chinese name from an
 * ordinary Chinese word.
 */
function isName(word: string): boolean {
  if (/[A-Z]/.test(word.slice(1))) return true
  return word.length >= 2 && word === word.toUpperCase()
}

/**
 * How much of a set of terms a text still says.
 *
 * A term is said when the text says it as it is, or — for a pair of Chinese
 * characters — when the text still says both of the characters, in whatever
 * words and in whatever order. Chinese has no spaces, so a rephrasing moves
 * the characters around; the meaning is still there even when the pair is
 * not.
 *
 * A set of no terms is said in full: there was nothing to lose.
 */
export function coverageOf(terms: string[], text: string): number {
  if (terms.length === 0) return 1
  const said = new Set(salientTokens(text))
  const characters = chineseCharacters(text)
  let covered = 0
  for (const term of terms) {
    if (said.has(term)) {
      covered += 1
      continue
    }
    if (isChinesePair(term) && characters.has(term[0]) && characters.has(term[1])) covered += 1
  }
  return covered / terms.length
}

/** The Chinese characters of a text, without their order. */
function chineseCharacters(text: string): Set<string> {
  const characters = new Set<string>()
  for (const match of text.matchAll(/[一-龥]/g)) characters.add(match[0])
  return characters
}

/** Whether a term is a pair of Chinese characters. */
function isChinesePair(term: string): boolean {
  return term.length === 2 && /[一-龥]/.test(term[0]) && /[一-龥]/.test(term[1])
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
- Keep every fact of the memories you were shown: a number, a version or a name that one of them says must survive in the body. Do not write a number, a version or a name that neither of them says — unless you are correcting the one that was wrong.
- A "supersede" is the one kind that corrects a memory, so it may name the number, the version or the name the old memory got wrong, as long as it is still about the same thing. A "merge" must keep the facts of both memories.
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
    const flaw = crossCheckProposal(problem, candidates)
    if (flaw) {
      rejected.push(`proposal ${index + 1} was dropped: ${flaw}`)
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

/**
 * Check that a proposal is faithful to the memories it talks about.
 *
 * The shape of a proposal can be checked by looking at the proposal alone:
 * the kind is one of three, the ids are on the table, the body is not empty.
 * Whether the proposal is *true* cannot. That needs the memories themselves,
 * so this is the second half of the check and it is the half that catches
 * the two ways a model loses a fact:
 *
 * - it merges two memories and keeps the substance of only one of them, or
 * - it writes a new number, a new version or a new name that neither of the
 *   memories ever said.
 *
 * A rephrasing is allowed. A rewrite that changes what the memory says is
 * not: the memory is not the model's to change, and a proposal that quietly
 * drops a fact is worse than no proposal at all.
 *
 * A correction is the one exception, and it is an exception by design: a
 * supersede exists to say what the old memory got wrong, so it is allowed to
 * name a version the card never named. What it may not do is become a
 * different memory — see `crossCheckSupersede`.
 *
 * Returns the reason the proposal is not sound, or nothing when it is.
 */
export function crossCheckProposal(
  proposal: ConsolidationProposal,
  candidates: ConsolidationCandidate[],
): string | undefined {
  const cards = new Map<string, MemoryCard>()
  for (const candidate of candidates) {
    cards.set(candidate.left.id, candidate.left)
    cards.set(candidate.right.id, candidate.right)
  }
  const target = cards.get(proposal.target)
  if (!target) return undefined
  const other = proposal.other ? cards.get(proposal.other) : undefined

  if (proposal.kind === 'merge') {
    if (!other) return undefined
    // The pair the model was shown decides which side is the left one: the
    // rejection has to name the card the reader can find.
    const pair = candidates.find(
      (candidate) =>
        (candidate.left.id === proposal.target && candidate.right.id === proposal.other) ||
        (candidate.left.id === proposal.other && candidate.right.id === proposal.target),
    )
    const left = pair ? pair.left : target
    const right = pair ? pair.right : other

    const leftTerms = ownTerms(left, right)
    if (leftTerms.length >= MIN_TERMS_TO_CHECK) {
      const coverage = coverageOf(leftTerms, proposal.body)
      if (coverage < MIN_COVERAGE) {
        return `the merged text drops what the left card said (coverage ${coverage.toFixed(2)} of its own terms)`
      }
    }
    const rightTerms = ownTerms(right, left)
    if (rightTerms.length >= MIN_TERMS_TO_CHECK) {
      const coverage = coverageOf(rightTerms, proposal.body)
      if (coverage < MIN_COVERAGE) {
        return `the merged text drops what the right card said (coverage ${coverage.toFixed(2)} of its own terms)`
      }
    }

    const invented = inventedFact(proposal.body, [left, right])
    if (invented) return `the new text states a fact neither card mentions: ${invented}`

    const limit = MAX_LENGTH_SHARE * (left.body.length + right.body.length)
    if (proposal.body.length > limit) {
      return `the merged text is much longer than the two memories it merges (${proposal.body.length} characters against ${limit.toFixed(0)}) — it reads like a new memory, not a merge`
    }
    return undefined
  }

  // A supersede replaces a memory with a corrected one, and an expand adds
  // to a memory that was right. They are judged differently, because a
  // correction is *meant* to say something the old memory did not.
  if (proposal.kind === 'supersede') {
    return crossCheckSupersede(proposal, target)
  }

  // An expand adds to a memory: the memory was right, and the fuller text has
  // to keep saying it. A rephrasing is allowed — "the published name was
  // changed" and "the name we publish under" say the same thing — but the
  // facts of the memory have to survive, and the text may not bring a number,
  // a version or a name that the memory never said.
  const terms = salientTokens(`${target.title} ${target.body}`)
  if (terms.length >= MIN_TERMS_TO_CHECK) {
    const coverage = coverageOf(terms, proposal.body)
    if (coverage < MIN_COVERAGE) {
      return `the rewritten text drops what the target card said (coverage ${coverage.toFixed(2)} of its own terms)`
    }
  }

  const invented = inventedFact(proposal.body, other ? [target, other] : [target])
  if (invented) return `the new text states a fact the card does not mention: ${invented}`

  const limit = EXPAND_MAX_LENGTH_SHARE * target.body.length
  if (proposal.body.length > limit) {
    return `the rewritten text is much longer than the memory it comes from (${proposal.body.length} characters against ${limit.toFixed(0)}) — it reads like a new memory`
  }
  return undefined
}

/**
 * Check a correction against the memory it corrects.
 *
 * A correction is allowed to say what the old memory got wrong — that is the
 * whole point of it — so the question is not whether the facts survived but
 * whether it is still the *same* memory being corrected. A text that talks
 * about something else is not a correction, it is a different memory wearing
 * the old one's name.
 *
 * So the bar is a low one: a correction may change every fact it names, but
 * it must still overlap the memory it corrects, and a little overlap is
 * enough to show that it does. There is no invented-fact check here — a
 * correction is allowed to name a version, a number or a name that the card
 * never said, because that is what a correction is for.
 *
 * A correction may be fuller than the memory it replaces, but not without
 * bound: a text that runs away from the length of the card is a new memory
 * wearing the old one's name, and that is caught here as well.
 */
function crossCheckSupersede(proposal: ConsolidationProposal, target: MemoryCard): string | undefined {
  const terms = salientTokens(`${target.title} ${target.body}`)
  if (terms.length >= MIN_TERMS_TO_CHECK) {
    const coverage = coverageOf(terms, proposal.body)
    if (coverage < SUPERSEDE_MIN_COVERAGE) {
      return `the new text is not about the same thing as the target card (coverage ${coverage.toFixed(2)} of its terms)`
    }
  }

  const limit = EXPAND_MAX_LENGTH_SHARE * target.body.length
  if (proposal.body.length > limit) {
    return `the rewritten text is much longer than the memory it comes from (${proposal.body.length} characters against ${limit.toFixed(0)}) — it reads like a new memory`
  }
  return undefined
}

/**
 * The terms one card says that the other card does not.
 *
 * These are the terms a merge has to carry over: the words that only one of
 * the two memories knows, and that would be lost if the merged text was only
 * a copy of the other one.
 */
function ownTerms(card: MemoryCard, other: MemoryCard): string[] {
  const theirs = new Set(salientTokens(`${other.title} ${other.body}`))
  return salientTokens(`${card.title} ${card.body}`).filter((term) => !theirs.has(term))
}

/**
 * The first fact of a text that the source memories never said.
 *
 * The whole memory is looked at — title, body, aliases and the way it says
 * to be checked — because a name may live in any of them.
 */
function inventedFact(body: string, sources: MemoryCard[]): string | undefined {
  const known = new Set<string>()
  for (const source of sources) {
    const text = [source.title, source.body, source.aliases.join(' '), source.verification].join(' ')
    for (const fact of factTokens(text)) known.add(fact)
  }
  for (const fact of factTokens(body)) {
    if (!known.has(fact)) return fact
  }
  return undefined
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
