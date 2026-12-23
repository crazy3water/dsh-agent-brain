/**
 * The two tools the model has on the memory layer.
 *
 * `recall_memory` is the hippocampus: the model asks for a memory by its id,
 * or searches for one by word. The body it gets back is the memory; the index
 * in the prompt is only the clue that the memory exists.
 *
 * `propose_memory` is the other half: the model cannot write a memory, it can
 * only propose one. The proposal waits for a human. That is the whole point
 * of the arrangement — a model that may rewrite its own memory is a model that
 * can be talked into anything.
 *
 * Both tools read the session from the execution context, so the *source* of
 * a memory is filled in by the host and never by the model. A model asked to
 * cite itself would cite itself generously.
 */
import type { Context } from '@deepseek-ai/cordis'
// Loads the `ctx.tools` declaration of the tools service.
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { validateProposal, validateSource } from './card'
import { CardError } from './card-error'
import type { SessionCoordinates } from './coordinates'
import type { BrainLibrary } from './library'

/**
 * The session the tool call happened in, as far as the host can tell.
 *
 * The agent *is* the session: `exec.agent.id` is the session id, and
 * `exec.agent.session.id` is the same number seen from the other side.
 */
function callerSession(exec: ToolRunContext): string | undefined {
  const agent = (exec as { agent?: { id?: unknown; session?: { id?: unknown } } }).agent
  const fromAgent = agent?.id
  if (typeof fromAgent === 'string' && fromAgent) return fromAgent
  const fromSession = agent?.session?.id
  if (typeof fromSession === 'string' && fromSession) return fromSession
  return undefined
}

/** The parts of a card the model-facing helpers need. */
interface CardLike {
  id: string
  type?: string
  title: string
  aliases: string[]
  body: string
  verification?: string
  source?: { session: string; messages: number[]; at: string }
  state?: string
  approvedAt?: string
  sourceState?: 'local' | 'missing' | 'unknown'
}

/**
 * Whether a memory was already standing when this session began.
 *
 * Approval and effect are two different things: a human may approve a memory
 * in the middle of a conversation, and that memory is real from that moment
 * on — but the session did not *start* with it, so it is not part of the
 * standing knowledge the model was given at the start.
 *
 * A memory without an approval stamp predates the stamps, and a session
 * without a standing layer has nothing to compare against; in both cases the
 * memory is treated as standing, because the honest answer there is "cannot
 * tell", and "cannot tell" must not be reported as "not in force".
 */
function isInForce(card: CardLike, standingSince: number | undefined): boolean {
  if (!card.approvedAt) return true
  if (standingSince === undefined) return true
  const approved = Date.parse(card.approvedAt)
  if (!Number.isFinite(approved)) return true
  return approved <= standingSince
}

/** The card as the model sees it: enough to recognise it, and the body. */
function cardView(card: CardLike, inForce: boolean): Record<string, unknown> {
  return {
    id: card.id,
    type: card.type ?? 'lesson',
    title: card.title,
    aliases: card.aliases,
    body: card.body,
    verification: card.verification ?? '',
    source: card.source ?? { session: '', messages: [0, 0], at: '' },
    state: card.state ?? 'cold',
    approvedAt: card.approvedAt ?? '',
    inForce,
    sourceState: card.sourceState ?? 'unknown',
  }
}

/** Find a card by id, or by a word that appears in its title, aliases or body. */
function findCards(cards: CardLike[], id: string | undefined, query: string | undefined): CardLike[] {
  if (id) {
    const wanted = id.trim().toLowerCase()
    const exact = cards.filter((card) => card.id.toLowerCase() === wanted)
    if (exact.length) return exact
    const loose = cards.filter((card) => card.id.toLowerCase().includes(wanted))
    if (loose.length) return loose
  }
  if (query) {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return cards.filter((card) => {
      const haystack = [card.title, card.body, ...card.aliases].join('\n').toLowerCase()
      return haystack.includes(needle)
    })
  }
  return []
}

/**
 * Install the memory tools on the host context.
 *
 * @returns a disposer that unregisters both tools.
 */
export function registerMemoryTools(
  ctx: Context,
  library: BrainLibrary,
  coordinates: SessionCoordinates,
): () => void {
  const recall: ToolDefinition = {
    name: 'recall_memory',
    description:
      'Fetch a memory this brain already holds. Give the id of the memory (the ' +
      'id is in the brain index in your prompt), or a word to search for. The ' +
      'result is the memory itself, not the index line: the index only says that ' +
      'a memory exists. Recalling a memory makes it hot, so it survives the next ' +
      'forgetting pass.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The id of the memory, as listed in the brain index.',
        },
        query: {
          type: 'string',
          description: 'A word to look for in the titles, aliases and bodies.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          found: { type: 'boolean' },
          count: { type: 'number' },
          memories: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                type: { type: 'string' },
                title: { type: 'string' },
                aliases: { type: 'array', items: { type: 'string' } },
                body: { type: 'string' },
                verification: { type: 'string' },
                source: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    session: { type: 'string' },
                    messages: { type: 'array', items: { type: 'number' } },
                    at: { type: 'string' },
                  },
                  required: ['session', 'messages', 'at'],
                },
                state: { type: 'string' },
                approvedAt: { type: 'string' },
                inForce: { type: 'boolean' },
                sourceState: { type: 'string', enum: ['local', 'missing', 'unknown'] },
              },
              required: ['id', 'type', 'title', 'aliases', 'body', 'verification', 'source', 'state'],
            },
          },
          note: { type: 'string' },
        },
        required: ['found', 'count'],
      },
      render: (_args, value) => {
        const row = value as {
          found: boolean
          count: number
          memories?: Record<string, unknown>[]
          note?: string
        }
        if (!row.found) {
          return [
            {
              type: 'text',
              text:
                row.note ??
                'No memory matched. The brain index in the prompt lists every memory that exists.',
            },
          ]
        }
        const lines = (row.memories ?? []).map((memory) => {
          const body = String(memory.body ?? '')
          return [
            `[${String(memory.type)}] ${String(memory.id)} — ${String(memory.title)}`,
            `Aliases: ${(memory.aliases as string[] | undefined)?.join(', ') ?? ''}`,
            body,
            `Check it with: ${String(memory.verification ?? '')}`,
            `Came from: session ${String((memory.source as { session?: string } | undefined)?.session ?? '')}`,
            ...(memory.inForce === false
              ? [
                  'Standing: not yet — this memory was approved after this session began, so it joins the standing layer in the next session, not in this one.',
                ]
              : []),
            ...(memory.sourceState === 'missing'
              ? [
                  'The conversation this memory came from is not on this machine: the memory itself is intact, but the original words cannot be quoted.',
                ]
              : []),
          ].join('\n')
        })
        return [
          {
            type: 'text',
            text: `${row.count} memor${row.count === 1 ? 'y' : 'ies'}:\n\n${lines.join('\n\n')}`,
          },
        ]
      },
    },
    async execute(args, exec) {
      const input = (args ?? {}) as Record<string, unknown>
      const id = typeof input.id === 'string' ? input.id : undefined
      const query = typeof input.query === 'string' ? input.query : undefined
      const sessionId = callerSession(exec)
      if (!sessionId) throw new Error('recall_memory needs a session')

      const { brain } = library.bindingOf(sessionId)
      if (!brain) {
        return {
          found: false,
          count: 0,
          note:
            'This session is not bound to a brain, so it has no memories to recall. ' +
            'The user can bind one in the brain panel.',
        }
      }

      const cards = library.listMemories(brain.id)
      const matches = findCards(cards, id, query)
      if (matches.length === 0) {
        return {
          found: false,
          count: 0,
          note: 'No memory matched that id or word.',
        }
      }

      // When this session's standing layer was written: a memory approved
      // after that moment is real, but this session did not begin with it.
      const standingSince = library.standingSince(sessionId)

      const recalled = matches.slice(0, 3).map((card) => {
        library.touchMemory(brain.id, card.id)
        return cardView(card, isInForce(card, standingSince))
      })
      return { found: true, count: recalled.length, memories: recalled }
    },
    presentCall: (args) => {
      const input = (args ?? {}) as { id?: string; query?: string }
      return {
        card: 'generic',
        title: 'Recall a memory',
        kind: 'other',
        rawInput: input.id ?? input.query ?? '',
      }
    },
  }

  const propose: ToolDefinition = {
    name: 'propose_memory',
    description:
      'Propose a memory for this brain: a decision that was made, a preference ' +
      'the user stated, or a lesson worth keeping. A proposal is not a memory ' +
      'yet: a human reads it and approves or rejects it. Keep the body short ' +
      'and concrete, and give at least two aliases, so the memory can be found ' +
      'later by the words the user will actually use.',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['decision', 'preference', 'lesson'],
          description:
            'decision (a choice that was made), preference (how the user wants ' +
            'things done), lesson (something learned the hard way).',
        },
        title: {
          type: 'string',
          description: 'One line that names the memory.',
        },
        aliases: {
          type: 'array',
          items: { type: 'string' },
          description:
            'At least two different words the user might use to ask for this ' +
            'memory later. One way to ask is not a way to find.',
        },
        body: {
          type: 'string',
          description:
            'The memory itself: what is true, in the words that will still be ' +
            'true next month.',
        },
        verification: {
          type: 'string',
          description: 'How to check that the memory is still true.',
        },
        rationale: {
          type: 'string',
          description: 'Why this is worth remembering.',
        },
      },
      required: ['type', 'title', 'aliases', 'body', 'verification', 'rationale'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          proposal_id: { type: 'string' },
          title: { type: 'string' },
          state: { type: 'string' },
          note: { type: 'string' },
        },
        required: ['proposal_id', 'title', 'state'],
      },
      render: (_args, value) => {
        const row = value as { proposal_id: string; title: string; note?: string }
        return [
          {
            type: 'text',
            text:
              `Proposed "${row.title}" (${row.proposal_id}). ` +
              (row.note ??
                'It waits for a human to approve it; it becomes a memory only after that, and it takes effect in the next session.'),
          },
        ]
      },
    },
    async execute(args, exec) {
      const sessionId = callerSession(exec)
      if (!sessionId) throw new Error('propose_memory needs a session')
      const { brain } = library.bindingOf(sessionId)
      if (!brain) {
        throw new Error(
          'This session is not bound to a brain, so there is nowhere to propose a memory.',
        )
      }

      let input
      try {
        input = validateProposal(args)
      } catch (error) {
        if (error instanceof CardError) throw new Error(error.message)
        throw error
      }

      // The source is the host's to write: the model does not get to cite
      // itself, and the user does not get to type a session id.
      const [start, end] = coordinates.range(sessionId)
      const proposal = library.addProposal(
        brain.id,
        input,
        validateSource({
          session: sessionId,
          messages: [start, end],
          at: new Date().toISOString(),
        }),
      )

      return {
        proposal_id: proposal.id,
        title: proposal.title,
        state: 'proposed',
        note:
          'It waits for a human to approve it; it becomes a memory only after that, ' +
          'and it takes effect in the next session.',
      }
    },
    presentCall: (args) => {
      const input = (args ?? {}) as { title?: string }
      return {
        card: 'generic',
        title: 'Propose a memory',
        kind: 'other',
        rawInput: input.title ?? '',
      }
    },
  }

  const disposers: (() => void)[] = []
  try {
    disposers.push(ctx.tools.register(recall))
    disposers.push(ctx.tools.register(propose))
  } catch (error) {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // Nothing else can be done about a failing disposer.
      }
    }
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // A tool that cannot be unregistered must not stop the others.
      }
    }
    disposers.length = 0
  }
}
