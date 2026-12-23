/**
 * A memory card: the unit the hippocampus stores.
 *
 * A card is a Markdown file with a small fixed header. The header is what
 * makes the card findable, and it is deliberately not a summary:
 *
 * - `aliases` says how the memory will be *asked for* later, not what it is
 *   about. A card that only says "packaging" is never found by a question
 *   that says "npm".
 * - `source` says where the memory came from, so it can be walked back to the
 *   message it was derived from.
 * - `verification` says how to check that the memory is still true. A memory
 *   without a way to check it is a legend.
 *
 * The body is never destroyed. "Forgetting" in this system means *not
 * reachable from the projection*, never *gone*.
 */
import { CardError } from './card-error'

/** What kind of memory a card holds. */
export type CardType = 'decision' | 'preference' | 'lesson'

/** How prominent a card is in the projection. */
export type CardState = 'hot' | 'warm' | 'cold'

/** Where a memory came from. */
export interface CardSource {
  /** The session the memory was derived from. */
  session: string
  /** The message indexes inside that session. */
  messages: number[]
  /** When the memory was derived. */
  at: string
}

/** One memory card. */
export interface MemoryCard {
  id: string
  type: CardType
  title: string
  aliases: string[]
  source: CardSource
  verification: string
  rationale: string
  state: CardState
  lastRecalledAt: string
  body: string
  /**
   * When a human approved this memory.
   *
   * Approval is not the same thing as effect: a memory approved while a
   * session is running is not yet part of that session's standing knowledge,
   * because the session's standing layer was written when it started. The
   * timestamp is what lets the host say so, instead of leaving the model to
   * believe that a memory it can fetch is a rule it has always followed.
   *
   * Cards written before this field existed have none: they were approved
   * before the brain could say when.
   */
  approvedAt?: string
  /**
   * Set when this card is not a memory of its own but an *amendment* of
   * another card: the fields it wants to change.
   */
  patch?: CardPatch
  /** The card an amendment changes. */
  patchTarget?: string
}

/**
 * The fields an amendment may change.
 *
 * An amendment never changes the source: the memory keeps the origin it was
 * derived from, because the origin did not change — only the way it is
 * phrased.
 */
export interface CardPatch {
  title?: string
  aliases?: string[]
  body?: string
  verification?: string
}

/** The card types this plugin understands. */
export const CARD_TYPES: readonly CardType[] = ['decision', 'preference', 'lesson']

/** The states a card can be in. */
export const CARD_STATES: readonly CardState[] = ['hot', 'warm', 'cold']

/**
 * Parse a card from its file content.
 *
 * The front matter is parsed with a small reader that understands the subset
 * of YAML the plugin writes: scalars, inline arrays, inline maps and one
 * level of nested maps. A card written by a human in a slightly different
 * shape is still read; a card that is missing its header is refused.
 */
export function parseCard(text: string): MemoryCard {
  const { front, body } = splitFrontMatter(text)
  const fields = parseFrontMatter(front)
  const source = readMap(fields.source)
  const messages = Array.isArray(source.messages)
    ? source.messages.map((value) => Number(value)).filter((value) => Number.isFinite(value))
    : []

  const card: MemoryCard = {
    id: readString(fields.id),
    type: readString(fields.type) as CardType,
    title: readString(fields.title),
    aliases: Array.isArray(fields.aliases) ? fields.aliases.map((value) => readString(value)) : [],
    source: {
      session: readString(source.session),
      messages,
      at: readString(source.at),
    },
    verification: readString(fields.verification),
    rationale: readString(fields.rationale),
    state: (readString(fields.state) || 'warm') as CardState,
    lastRecalledAt: readString(fields.last_recalled_at),
    body: body.trim(),
  }

  const approvedAt = readString(fields.approved_at)
  if (approvedAt) card.approvedAt = approvedAt

  const patchTarget = readString(fields.patch_target)
  if (patchTarget) {
    card.patchTarget = patchTarget
    card.patch = readPatch(fields.patch)
  }

  if (!card.id) throw new CardError('card/invalid', 'The card has no id.')
  if (!CARD_TYPES.includes(card.type)) {
    throw new CardError('card/invalid', `The card "${card.id}" has an unknown type: ${card.type}`)
  }
  return card
}

/**
 * Write a card back out.
 *
 * The writer is canonical: the same card always produces the same bytes, so
 * git history stays readable.
 */
export function serializeCard(card: MemoryCard): string {
  const lines = [
    '---',
    `id: ${scalar(card.id)}`,
    `type: ${scalar(card.type)}`,
    `title: ${scalar(card.title)}`,
    `aliases: [${card.aliases.map((alias) => scalar(alias)).join(', ')}]`,
    'source:',
    `  session: ${scalar(card.source.session)}`,
    `  messages: [${card.source.messages.join(', ')}]`,
    `  at: ${scalar(card.source.at)}`,
    `verification: ${scalar(card.verification)}`,
    `rationale: ${scalar(card.rationale)}`,
    `state: ${scalar(card.state)}`,
    `last_recalled_at: ${scalar(card.lastRecalledAt)}`,
  ]
  if (card.approvedAt) lines.push(`approved_at: ${scalar(card.approvedAt)}`)
  if (card.patchTarget) {
    lines.push(`patch_target: ${scalar(card.patchTarget)}`)
    lines.push('patch:')
    const patch = card.patch ?? {}
    if (patch.title !== undefined) lines.push(`  title: ${scalar(patch.title)}`)
    if (patch.aliases !== undefined) {
      lines.push(`  aliases: [${patch.aliases.map((alias) => scalar(alias)).join(', ')}]`)
    }
    if (patch.body !== undefined) lines.push(`  body: ${scalar(patch.body)}`)
    if (patch.verification !== undefined) {
      lines.push(`  verification: ${scalar(patch.verification)}`)
    }
  }
  lines.push('---', '')
  return `${lines.join('\n')}\n${card.body.trim()}\n`
}

/** Read the patch of an amendment out of its front matter. */
function readPatch(value: unknown): CardPatch {
  const map = readMap(value)
  const patch: CardPatch = {}
  if (map.title !== undefined) patch.title = readString(map.title)
  if (Array.isArray(map.aliases)) {
    patch.aliases = map.aliases.map((entry) => readString(entry)).filter((entry) => entry.length > 0)
  }
  if (map.body !== undefined) patch.body = readString(map.body)
  if (map.verification !== undefined) patch.verification = readString(map.verification)
  return patch
}

/**
 * Apply an amendment to a card.
 *
 * The source, the state and the recall history are *not* amendable: they are
 * facts about where the memory came from and how it was used, not opinions
 * about how it should read.
 */
export function applyPatch(card: MemoryCard, patch: CardPatch): MemoryCard {
  const next: MemoryCard = { ...card }
  if (patch.title !== undefined) next.title = patch.title
  if (patch.aliases !== undefined) next.aliases = patch.aliases.slice(0, 3)
  if (patch.body !== undefined) next.body = patch.body
  if (patch.verification !== undefined) next.verification = patch.verification
  return next
}

/**
 * A proposal as the model submits it.
 *
 * The source is deliberately *not* part of it: the model does not get to say
 * where a memory came from. The host writes the source, and only the host.
 */
export interface ProposalInput {
  type: CardType
  title: string
  aliases: string[]
  body: string
  verification: string
  rationale: string
}

/**
 * Check a proposal against the intake contract.
 *
 * Every field is required and a missing field is an *error*, not a warning:
 * a proposal that is missing its aliases can never be found again. Refusing
 * early keeps the approval queue free of half-written cards.
 */
export function validateProposal(raw: unknown): ProposalInput {
  if (!raw || typeof raw !== 'object') {
    throw new CardError('card/invalid', 'The proposal is not an object.')
  }
  const record = raw as Record<string, unknown>

  const type = readString(record.type)
  if (!type) {
    throw new CardError(
      'card/missing-field',
      `type is required: one of ${CARD_TYPES.join(', ')}.`,
    )
  }
  if (!CARD_TYPES.includes(type as CardType)) {
    throw new CardError(
      'card/bad-type',
      `type must be one of ${CARD_TYPES.join(', ')}; got "${type}".`,
    )
  }

  const title = readString(record.title)
  if (!title) throw new CardError('card/missing-field', 'title is required.')

  const aliases = Array.isArray(record.aliases)
    ? record.aliases.map((value) => readString(value)).filter((value) => value.length > 0)
    : []
  if (aliases.length < 2) {
    throw new CardError(
      'card/missing-field',
      'aliases is required: give 2 or 3 ways this memory will be asked for later.',
    )
  }

  const body = readString(record.body)
  if (!body) throw new CardError('card/missing-field', 'body is required: the memory itself.')

  const verification = readString(record.verification)
  if (!verification) {
    throw new CardError(
      'card/missing-field',
      'verification is required: how to check that this memory is still true.',
    )
  }

  const rationale = readString(record.rationale)
  if (!rationale) {
    throw new CardError('card/missing-field', 'rationale is required: why this is worth keeping.')
  }

  return {
    type: type as CardType,
    title,
    aliases: aliases.slice(0, 3),
    body,
    verification,
    rationale,
  }
}

/**
 * Check an amendment against the intake contract.
 *
 * An amendment changes how a memory reads, not where it came from. So it is
 * checked like a proposal, with two differences: it must name the card it
 * amends, and it must actually change something.
 */
export function validateAmendment(raw: unknown): { target: string; patch: CardPatch } {
  if (!raw || typeof raw !== 'object') {
    throw new CardError('card/invalid', 'The amendment is not an object.')
  }
  const record = raw as Record<string, unknown>
  const target = readString(record.patch_target ?? record.patchTarget)
  if (!target) {
    throw new CardError('card/missing-field', 'patch_target is required: which card to amend.')
  }

  const patch = readPatch(record.patch)
  const changes = Object.keys(patch)
  if (changes.length === 0) {
    throw new CardError('card/missing-field', 'The amendment changes nothing.')
  }
  if (patch.aliases !== undefined && patch.aliases.length < 2) {
    throw new CardError(
      'card/missing-field',
      'An amended alias list still needs 2 or 3 ways this memory will be asked for later.',
    )
  }
  if (patch.body !== undefined && !patch.body) {
    throw new CardError('card/missing-field', 'An amended body cannot be empty.')
  }
  return { target, patch }
}

/**
 * Check the source of a memory.
 *
 * A memory without a source cannot be walked back to, so the source is
 * checked as strictly as the body — only by the host, which is the only party
 * allowed to write one.
 */
export function validateSource(raw: unknown): CardSource {
  const source = readMap(raw)
  const session = readString(source.session)
  if (!session) {
    throw new CardError('card/missing-field', 'source.session is required: which session.')
  }
  const rawMessages = Array.isArray(source.messages) ? source.messages : []
  const messages = rawMessages
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
  if (messages.length === 0) {
    throw new CardError('card/missing-field', 'source.messages is required: which messages.')
  }
  const at = readString(source.at)
  if (!at) {
    throw new CardError('card/missing-field', 'source.at is required: when it was derived.')
  }
  return { session, messages, at }
}

/**
 * Build a card id out of a date and a title.
 *
 * The id has to read like a label a human can find in a directory listing:
 * the month it was taken, and what it is about.
 */
export function makeCardId(title: string, at: Date = new Date()): string {
  const month = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return `${month}-${slug || 'memory'}`
}

/** The one-line summary of a card body: its first sentence. */
export function cardSummary(body: string): string {
  const first = body.trim().split('\n')[0]?.trim() ?? ''
  const sentence = first.match(/^.*?[.!?。！？](\s|$)/)
  return (sentence ? sentence[0] : first).trim()
}

/** Split the front matter from the body of a card. */
function splitFrontMatter(text: string): { front: string[]; body: string } {
  const lines = text.replace(/^﻿/, '').split('\n')
  if (lines[0]?.trim() !== '---') {
    throw new CardError('card/invalid', 'The card has no front matter.')
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
  if (end < 0) throw new CardError('card/invalid', 'The front matter is not closed.')
  return { front: lines.slice(1, end), body: lines.slice(end + 1).join('\n') }
}

/**
 * Read the front matter.
 *
 * A deliberately small reader: scalars, inline arrays, inline maps, one level
 * of nested maps and block lists. It is not a YAML implementation and does not
 * try to be — it reads what the plugin writes and what a human plausibly
 * types into a card header.
 */
function parseFrontMatter(lines: string[]): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  const frames: { indent: number; map: Record<string, unknown>; key?: string }[] = [
    { indent: -1, map: root },
  ]
  /** A key whose value is still unknown: a nested map or a block list. */
  let pending: { frame: (typeof frames)[number]; key: string; value: unknown } | undefined

  const top = () => frames[frames.length - 1]

  for (const raw of lines) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue
    const indent = raw.length - raw.trimStart().length
    const line = raw.trim()

    if (line.startsWith('- ') || line === '-') {
      const value = line === '-' ? '' : unquote(line.slice(2).trim())
      if (pending) {
        if (!Array.isArray(pending.value)) {
          // The key was a block list after all, not a nested map.
          const list: unknown[] = []
          pending.value = list
          pending.frame.map[pending.key] = list
        }
        ;(pending.value as unknown[]).push(value)
        continue
      }
      continue
    }

    if (pending && !Array.isArray(pending.value)) {
      // The pending key opens a nested map: enter it.
      frames.push({ indent, map: pending.value as Record<string, unknown> })
      pending = undefined
    } else {
      pending = undefined
    }

    while (frames.length > 1 && indent < top().indent) frames.pop()

    const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line)
    if (!match) continue
    const [, key, rest] = match
    const value = rest.trim()
    const frame = top()

    if (value === '') {
      // Unknown yet: a nested map or a block list, decided by the next line.
      frame.map[key] = {}
      pending = { frame, key, value: frame.map[key] }
      continue
    }

    frame.map[key] = parseScalarValue(value)
  }

  return root
}

/** Read one front matter value. */
function parseScalarValue(value: string): unknown {
  if (value.startsWith('[') && value.endsWith(']')) {
    return splitInline(value.slice(1, -1)).map((item) => unquote(item))
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const map: Record<string, unknown> = {}
    for (const part of splitInline(value.slice(1, -1))) {
      const index = part.indexOf(':')
      if (index < 0) continue
      map[part.slice(0, index).trim()] = parseScalarValue(part.slice(index + 1).trim())
    }
    return map
  }
  return unquote(value)
}

/** Split an inline list on commas that are not inside quotes or brackets. */
function splitInline(text: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0
  let quote = ''
  for (const character of text) {
    if (quote) {
      current += character
      if (character === quote) quote = ''
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      current += character
      continue
    }
    if (character === '[' || character === '{') depth++
    if (character === ']' || character === '}') depth--
    if (character === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += character
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

/** Remove the quotes around a scalar. */
function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\n/g, '\n')
      .replace(/\\\\/g, '\\')
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  return value
}

/** Quote a scalar when it would otherwise be misread. */
function scalar(value: string): string {
  if (value === '') return '""'
  if (/^[\s]|[\s]$|[:#\[\]{},"'&*!|>%@`]/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
  }
  return value
}

/** Read a string out of an unknown value. */
function readString(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** Read a map out of an unknown value. */
function readMap(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
