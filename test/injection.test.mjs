/**
 * The two ways the plugin reaches the model: the injection and the guard.
 *
 * Both are promises about behaviour, so both are tested as behaviour:
 * the injected prefix must not move, and the model must not be able to
 * rewrite the file that was injected.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BRAIN_FILE_NAME,
  BrainLibrary,
  BrainStore,
  buildInjectionBlock,
  installBrainInjection,
  openDatabase,
  registerBrainGuard,
} = await import('../lib/index.js')

/** A library, a store and a brain to work with. */
function withBrain(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-inject-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, { root: join(directory, 'brains') })
  const brain = library.createBrain({ name: 'Editor', description: '' })
  try {
    run({ library, store, brain, directory })
  } finally {
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

/** A context that records the sections an agent installs. */
function fakeAgent(sessionId) {
  const sections = []
  let disposed = false
  return {
    id: 'agent-1',
    session: { id: sessionId },
    sections,
    get disposed() {
      return disposed
    },
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      inject(_dependencies, setup) {
        setup({
          systemPrompt: {
            getSectionOrder: () => 100,
            section: (definition) => sections.push(definition),
          },
        })
        return {
          dispose() {
            disposed = true
          },
        }
      },
    },
  }
}

/** A host context that captures the tool guard. */
function fakeHostContext() {
  let guard
  return {
    get guard() {
      return guard
    },
    logger: { info() {}, warn() {}, error() {} },
    tools: {
      guard(fn) {
        guard = fn
        return () => {
          guard = undefined
        }
      },
    },
  }
}

test('the injected block carries the brain and the file', () => {
  const block = buildInjectionBlock({ id: 'editor-abc123', name: 'Editor' }, '# Editor\n\nBe brief.\n')

  assert.match(block, /<brain-identity>/)
  assert.match(block, /<\/brain-identity>/)
  assert.match(block, /--- BEGIN BRAIN ---/)
  assert.match(block, /--- END BRAIN ---/)
  assert.match(block, /brain id: editor-abc123/)
  assert.match(block, /Be brief\./)
})

test('the block carries nothing that moves between turns', () => {
  const first = buildInjectionBlock({ id: 'editor-abc123', name: 'Editor' }, 'Be brief.\n')
  const second = buildInjectionBlock({ id: 'editor-abc123', name: 'Editor' }, 'Be brief.\n')

  assert.equal(first, second, 'the same brain produces the same prefix')
  assert.doesNotMatch(first, /\b\d{10,}\b/, 'no timestamp leaks into the prefix')
  assert.doesNotMatch(first, /session-/, 'no session id leaks into the prefix')
  assert.doesNotMatch(
    first,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
    'no uuid leaks into the prefix',
  )
})

test('braces in the brain file stay literal', () => {
  const block = buildInjectionBlock({ id: 'editor-abc123', name: 'Editor' }, 'Use {{name}} as is.\n')
  assert.match(block, /Use \{\{name\}\} as is\./)
})

test('a bound session gets one frozen section', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-1', brain.id)
    const agent = fakeAgent('session-1')

    const dispose = installBrainInjection({ logger: { info() {} } }, store, agent)

    assert.equal(agent.sections.length, 1)
    const section = agent.sections[0]
    assert.equal(section.name, 'dsh-agent-brain:identity')
    assert.equal(section.interpolate, false)
    assert.equal(section.order, 110)

    const before = section.text()
    assert.match(before, /Be brief\./ === false ? /never matches/ : /Editor/)

    // The file changes, the session does not: the prefix stays byte-identical.
    writeFileSync(join(brain.root, BRAIN_FILE_NAME), '# Editor\n\nSomething else.\n', 'utf8')
    assert.equal(section.text(), before, 'the injected text is frozen for the session')

    assert.equal(typeof dispose, 'function')
    dispose()
    assert.equal(agent.disposed, true)
  })
})

test('an unbound session gets no injection', () => {
  withBrain(({ store }) => {
    const agent = fakeAgent('session-unbound')
    const dispose = installBrainInjection({ logger: { info() {} } }, store, agent)

    assert.equal(dispose, undefined)
    assert.equal(agent.sections.length, 0)
  })
})

test('an empty brain injects nothing', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-2', brain.id)
    writeFileSync(join(brain.root, BRAIN_FILE_NAME), '   \n', 'utf8')

    const agent = fakeAgent('session-2')
    const dispose = installBrainInjection({ logger: { info() {} } }, store, agent)

    assert.equal(dispose, undefined)
    assert.equal(agent.sections.length, 0)
  })
})

test('the guard refuses to let the model rewrite a brain', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-3', brain.id)
    const ctx = fakeHostContext()
    registerBrainGuard(ctx, store)

    const refusal = ctx.guard({
      name: 'write',
      arguments: { file_path: join(brain.root, BRAIN_FILE_NAME) },
      agent: { session: { id: 'session-3' } },
    })

    assert.equal(typeof refusal, 'string')
    assert.match(refusal, /maintained by a human/)
    assert.match(refusal, /Editor/)

    const blocked = store.listAudit({ sessionId: 'session-3' }).filter((e) => e.kind === 'guard.block')
    assert.equal(blocked.length, 1, 'the refusal is written to the ledger')
  })
})

test('the guard lets a write outside a brain through', () => {
  withBrain(({ store }) => {
    const ctx = fakeHostContext()
    registerBrainGuard(ctx, store)

    const refusal = ctx.guard({
      name: 'write',
      arguments: { file_path: join(tmpdir(), 'somewhere-else.md') },
      agent: { session: { id: 'session-4' } },
    })

    assert.equal(refusal, undefined)
  })
})

test('the guard only watches the three file tools', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-5', brain.id)
    const ctx = fakeHostContext()
    registerBrainGuard(ctx, store)

    const refusal = ctx.guard({
      name: 'bash',
      arguments: { command: `rm ${join(brain.root, BRAIN_FILE_NAME)}` },
      agent: { session: { id: 'session-5' } },
    })

    // The shell is not covered in this milestone; the limitation is documented
    // rather than hidden.
    assert.equal(refusal, undefined)
  })
})
