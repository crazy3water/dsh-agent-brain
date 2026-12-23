/**
 * Approval and effect are two different things.
 *
 * A human may approve a memory in the middle of a conversation. The memory is
 * real from that moment on — but the session did not *start* with it, so it is
 * not part of the standing knowledge the model was given when the session
 * began. These tests pin that difference in three places: the prompt the
 * model reads, the value the recall tool returns, and the words the model
 * actually sees.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BrainLibrary,
  BrainStore,
  buildIndexBlock,
  buildInjectionBlock,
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

/** A library, its tools and a brain with one session bound to it. */
async function withBrain(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-standing-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, { root: join(directory, 'home') })
  const { ctx, tools } = fakeToolContext()
  const dispose = registerMemoryTools(ctx, library, { observe() {}, range() { return null } })
  const brain = library.createBrain({ name: 'Writer', description: 'drafts' })
  library.bindSession('session-1', brain.id)

  const propose = (title) =>
    library.addProposal(
      brain.id,
      {
        type: 'decision',
        title,
        aliases: ['house style'],
        body: 'Drafts use British English throughout.',
        verification: 'read any draft',
        rationale: 'The user said so once.',
      },
      { session: 'session-1', messages: [1, 2], at: new Date().toISOString() },
    )

  try {
    await run({ library, store, brain, tools, propose, dispose })
  } finally {
    dispose()
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

/** The text the model sees after a recall. */
function rendered(tool, value) {
  return tool.output
    .render({}, value)
    .map((part) => part.text)
    .join('\n')
}

/** A pause, so two timestamps are not the same millisecond. */
function tick() {
  return new Promise((resolve) => setTimeout(resolve, 5))
}

test('the injected block says that approved is not in force', () => {
  const block = buildInjectionBlock({ id: 'brain-1', name: 'Writer' }, 'The body.')
  assert.match(block, /approved is not in force/)
  assert.match(block, /next session, not in this one/)
})

test('the index says that a memory approved during this session joins the list next time', () => {
  const block = buildIndexBlock('- one memory')
  assert.match(block, /approved during this session joins the list in the next one/)
})

test('a memory approved before the session began is in force', async () => {
  await withBrain(async ({ library, brain, store, tools, propose }) => {
    const proposal = propose('The house style is British English')
    library.approveProposal(brain.id, proposal.id)
    await tick()

    // The brain was installed into this session after the approval.
    store.appendAudit({ kind: 'inject', brainId: brain.id, sessionId: 'session-1' })

    const recall = tools.get('recall_memory')
    const value = await recall.execute({ query: 'house style' }, { agent: { id: 'session-1' } })
    assert.equal(value.found, true)
    assert.equal(value.memories[0].inForce, true)
    assert.doesNotMatch(rendered(recall, value), /Standing: not yet/)
  })
})

test('a memory approved during the session is real, but not yet in force', async () => {
  await withBrain(async ({ library, brain, store, tools, propose }) => {
    // The brain was installed into this session first.
    store.appendAudit({ kind: 'inject', brainId: brain.id, sessionId: 'session-1' })
    await tick()

    const proposal = propose('The house style is British English')
    library.approveProposal(brain.id, proposal.id)

    const recall = tools.get('recall_memory')
    const value = await recall.execute({ query: 'house style' }, { agent: { id: 'session-1' } })
    assert.equal(value.found, true)
    assert.equal(value.memories[0].inForce, false)
    assert.ok(value.memories[0].approvedAt)
    assert.match(rendered(recall, value), /Standing: not yet/)
  })
})

test('the recall says where the memory came from, even when the origin is gone', async () => {
  await withBrain(async ({ library, brain, tools, propose }) => {
    const proposal = propose('The house style is British English')
    library.approveProposal(brain.id, proposal.id)

    const recall = tools.get('recall_memory')
    const value = await recall.execute({ query: 'house style' }, { agent: { id: 'session-1' } })
    assert.equal(value.memories[0].sourceState, 'unknown')
    assert.match(rendered(recall, value), /Came from: session session-1/)
  })
})
