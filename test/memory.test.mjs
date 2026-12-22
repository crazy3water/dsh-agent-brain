/**
 * The memory layer: the tools the model has, and the approval flow behind them.
 *
 * The rule these tests pin: a proposal is not a memory until a human says so,
 * and the source of a memory is written by the host — never by the model.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BrainLibrary,
  BrainStore,
  SessionCoordinates,
  openDatabase,
  registerMemoryTools,
} = await import('../lib/index.js')

/** A host context that records the registered tools. */
function fakeToolContext() {
  const tools = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(execute) {
      const disposer = execute()
      return () => {
        if (typeof disposer === 'function') disposer()
      }
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
  }
  return { ctx, tools }
}

/**
 * A session as the tool sees it.
 *
 * The agent *is* the session: the tool reads `exec.agent.id`, which is the
 * session id. There is no second id to keep in step.
 */
function fakeSession(id) {
  return { id }
}

/** The execution context of one tool call. */
function fakeExec(session) {
  return { agent: { id: session.id } }
}

/** A library, its tools and a brain with one session bound to it. */
async function withBrain(run, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-memory-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, { root: join(directory, 'brains') })
  const { ctx, tools } = fakeToolContext()
  const coordinates = new SessionCoordinates()
  const dispose = registerMemoryTools(ctx, library, coordinates)

  const brain = library.createBrain({ name: 'Editor', description: 'drafts' })
  const session = fakeSession('session-1')
  if (options.bound !== false) library.bindSession(session.id, brain.id)

  // The host watches the session log; the tracker is fed the same events.
  for (const event of options.events ?? []) {
    coordinates.observe(session.id, event)
  }

  try {
    await run({ library, brain, session, tools, dispose, coordinates })
  } finally {
    dispose()
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

const PROPOSAL = {
  type: 'decision',
  title: 'The npm package is dsh-agent-brain',
  aliases: ['npm', 'package name'],
  body: 'The package was renamed because `dsh-brain` was taken on npm.',
  verification: 'npm view dsh-agent-brain',
  rationale: 'The old name could not be published.',
}

test('the model proposes, the human approves', async () => {
  await withBrain(async ({ library, brain, session, tools }) => {
    const propose = tools.get('propose_memory')
    assert.ok(propose)

    const result = await propose.execute(PROPOSAL, fakeExec(session))
    assert.equal(result.state, 'proposed')
    assert.ok(result.proposal_id)

    // A proposal is not a memory: nothing recalls it yet.
    assert.deepEqual(library.listMemories(brain.id), [])
    assert.equal(library.listProposals(brain.id).length, 1)

    const memory = library.approveProposal(brain.id, result.proposal_id)
    assert.equal(memory.title, PROPOSAL.title)
    assert.equal(library.listMemories(brain.id).length, 1)
    assert.equal(library.listProposals(brain.id).length, 0)
  })
})

test('the source of a memory is written by the host, not by the model', async () => {
  await withBrain(async ({ library, brain, session, tools }) => {
    const propose = tools.get('propose_memory')
    const result = await propose.execute(PROPOSAL, fakeExec(session))

    const proposal = library.listProposals(brain.id)[0]
    assert.equal(proposal.source.session, 'session-1')
    assert.deepEqual(proposal.source.messages, [0, 0])
    assert.ok(proposal.source.at)
    assert.equal(result.proposal_id, proposal.id)
  })
})

test('the source range starts at the last message the human sent', async () => {
  await withBrain(
    async ({ library, brain, session, tools }) => {
      const propose = tools.get('propose_memory')
      await propose.execute(PROPOSAL, fakeExec(session))
      const proposal = library.listProposals(brain.id)[0]
      assert.deepEqual(proposal.source.messages, [17, 40])
    },
    {
      events: [
        { type: 'user/message', seq: 3 },
        { type: 'assistant/message', seq: 9 },
        { type: 'user/message', seq: 17 },
        { type: 'assistant/message', seq: 40 },
      ],
    },
  )
})

test('a proposal without its fields is refused, and the model is told which one', async () => {
  await withBrain(async ({ session, tools }) => {
    const propose = tools.get('propose_memory')
    await assert.rejects(
      () => propose.execute({ ...PROPOSAL, verification: '' }, fakeExec(session)),
      /verification/,
    )
    await assert.rejects(
      () => propose.execute({ ...PROPOSAL, aliases: ['npm'] }, fakeExec(session)),
      /alias/i,
    )
  })
})

test('a memory is recalled by id, and the recall makes it hot', async () => {
  await withBrain(async ({ library, brain, session, tools }) => {
    const propose = tools.get('propose_memory')
    const created = await propose.execute(PROPOSAL, fakeExec(session))
    library.approveProposal(brain.id, created.proposal_id)

    const recall = tools.get('recall_memory')
    const result = await recall.execute({ id: created.proposal_id }, fakeExec(session))
    assert.equal(result.found, true)
    assert.equal(result.count, 1)
    assert.equal(result.memories[0].body, PROPOSAL.body)

    const [memory] = library.listMemories(brain.id)
    assert.equal(memory.state, 'hot')
    assert.ok(memory.lastRecalledAt)
  })
})

test('a memory is recalled by a word the user would use', async () => {
  await withBrain(async ({ library, brain, session, tools }) => {
    const propose = tools.get('propose_memory')
    const created = await propose.execute(PROPOSAL, fakeExec(session))
    library.approveProposal(brain.id, created.proposal_id)

    const recall = tools.get('recall_memory')
    const result = await recall.execute({ query: 'package name' }, fakeExec(session))
    assert.equal(result.found, true)
    assert.equal(result.memories[0].title, PROPOSAL.title)
  })
})

test('a miss is a miss, not an invention', async () => {
  await withBrain(async ({ session, tools }) => {
    const recall = tools.get('recall_memory')
    const result = await recall.execute({ query: 'nothing at all' }, fakeExec(session))
    assert.equal(result.found, false)
    assert.equal(result.count, 0)
    assert.ok(result.note)
  })
})

test('a session without a brain is told so, in plain words', async () => {
  await withBrain(
    async ({ session, tools }) => {
      const recall = tools.get('recall_memory')
      const result = await recall.execute({ query: 'anything' }, fakeExec(session))
      assert.equal(result.found, false)
      assert.match(result.note, /not bound to a brain/)

      const propose = tools.get('propose_memory')
      await assert.rejects(
        () => propose.execute(PROPOSAL, fakeExec(session)),
        /not bound to a brain/,
      )
    },
    { bound: false },
  )
})

test('the projection lists the memories and nothing else', async () => {
  await withBrain(async ({ library, brain, session, tools }) => {
    const propose = tools.get('propose_memory')
    const created = await propose.execute(PROPOSAL, fakeExec(session))
    library.approveProposal(brain.id, created.proposal_id)

    const projection = library.projection(brain.id)
    assert.match(projection, /The npm package is dsh-agent-brain/)
    assert.match(projection, /aliases: npm, package name/)
  })
})
