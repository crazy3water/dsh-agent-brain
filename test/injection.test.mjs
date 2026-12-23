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
  brainMarker,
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

/** A context that records the sections and contexts an agent installs. */
function fakeAgent(sessionId) {
  const sections = []
  const contexts = []
  const listeners = new Map()
  let disposed = false
  return {
    id: 'agent-1',
    session: { id: sessionId },
    sections,
    contexts,
    get disposed() {
      return disposed
    },
    /** Fire a session event at the listeners the plugin registered. */
    emit(type, data) {
      for (const handler of [...(listeners.get('session/event') ?? [])]) {
        handler({ id: sessionId }, { type, data })
      }
    },
    ctx: {
      logger: { info() {}, warn() {}, error() {} },
      inject(_dependencies, setup) {
        setup({
          systemPrompt: {
            getSectionOrder: () => 100,
            getContextOrder: () => 100,
            section: (definition) => sections.push(definition),
            context: (definition) => contexts.push(definition),
          },
        })
        return {
          dispose() {
            disposed = true
          },
        }
      },
      on(event, handler) {
        const list = listeners.get(event) ?? []
        list.push(handler)
        listeners.set(event, list)
        return () => {
          listeners.set(
            event,
            (listeners.get(event) ?? []).filter((item) => item !== handler),
          )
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
    assert.match(before, /Editor/)

    // The file changes, the session does not: the prefix stays byte-identical.
    writeFileSync(join(brain.root, BRAIN_FILE_NAME), '# Editor\n\nSomething else.\n', 'utf8')
    assert.equal(section.text(), before, 'the injected text is frozen for the session')

    assert.equal(typeof dispose, 'function')
    dispose()
    assert.equal(agent.disposed, true)
  })
})

test('the brain travels on a second, required channel', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-1b', brain.id)
    const agent = fakeAgent('session-1b')

    installBrainInjection({ logger: { info() {} } }, store, agent)

    assert.equal(agent.contexts.length, 1)
    const context = agent.contexts[0]
    assert.equal(context.name, 'dsh-agent-brain:brain')
    // A required context survives a runtime-context suppression.
    assert.equal(context.required, true)
    assert.equal(context.interpolate, false)
    assert.equal(context.order, 90)
    assert.equal(
      context.text(),
      agent.sections[0].text(),
      'both channels carry the same brain',
    )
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

/** The system prompt the session committed, with or without the brain. */
function committedPrompt(text) {
  return { message: { content: [{ type: 'text', text }] } }
}

/** A runtime-context snapshot with the given contribution names. */
function snapshot(names) {
  return {
    source: {
      kind: 'runtime-context',
      form: 'snapshot',
      sections: names.map((name) => ({ name })),
    },
  }
}

test('a takeover is written to the ledger when the prompt drops the brain', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-6', brain.id)
    const agent = fakeAgent('session-6')
    installBrainInjection({ logger: { info() {} } }, store, agent)

    // The prompt the provider actually received, without the brain: a
    // complete persona section replaced every other section.
    agent.emit('system/message', committedPrompt('You are a deployment persona.'))

    const takeovers = store
      .listAudit({ sessionId: 'session-6' })
      .filter((entry) => entry.kind === 'inject.takeover')
    assert.equal(takeovers.length, 1, 'the takeover is recorded')
    assert.match(takeovers[0].detail, /section/)
  })
})

test('a takeover is recorded once, not on every turn', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-7', brain.id)
    const agent = fakeAgent('session-7')
    installBrainInjection({ logger: { info() {} } }, store, agent)

    agent.emit('system/message', committedPrompt('You are a deployment persona.'))
    agent.emit('system/message', committedPrompt('You are a deployment persona.'))
    agent.emit('system/message', committedPrompt('You are a deployment persona.'))

    const takeovers = store
      .listAudit({ sessionId: 'session-7' })
      .filter((entry) => entry.kind === 'inject.takeover')
    assert.equal(takeovers.length, 1, 'the ledger does not repeat itself')
  })
})

test('a brain that arrives is not a takeover', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-8', brain.id)
    const agent = fakeAgent('session-8')
    installBrainInjection({ logger: { info() {} } }, store, agent)

    agent.emit('system/message', committedPrompt(`You are an agent.\n${brainMarker(brain.id)}`))

    const takeovers = store
      .listAudit({ sessionId: 'session-8' })
      .filter((entry) => entry.kind === 'inject.takeover')
    assert.equal(takeovers.length, 0, 'a healthy prompt raises nothing')
  })
})

test('the recovery of a channel is written to the ledger', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-9', brain.id)
    const agent = fakeAgent('session-9')
    installBrainInjection({ logger: { info() {} } }, store, agent)

    agent.emit('system/message', committedPrompt(`You are an agent.\n${brainMarker(brain.id)}`))
    agent.emit('system/message', committedPrompt('You are a deployment persona.'))
    agent.emit('system/message', committedPrompt(`You are an agent.\n${brainMarker(brain.id)}`))

    const entries = store.listAudit({ sessionId: 'session-9' })
    assert.equal(entries.filter((entry) => entry.kind === 'inject.takeover').length, 1)
    assert.equal(entries.filter((entry) => entry.kind === 'inject.restored').length, 1)
  })
})

test('the runtime-context channel is watched as well', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-10', brain.id)
    const agent = fakeAgent('session-10')
    installBrainInjection({ logger: { info() {} } }, store, agent)

    agent.emit('user/message', snapshot(['dsh-agent-brain:brain']))
    agent.emit('user/message', snapshot(['something-else']))

    const lost = store
      .listAudit({ sessionId: 'session-10' })
      .filter((entry) => entry.kind === 'inject.lost')
    assert.equal(lost.length, 1, 'the loss of the second channel is recorded')
    assert.match(lost[0].detail, /context/)
  })
})

test('a brain edited mid-session reaches the model through the tail', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-11', brain.id)
    const agent = fakeAgent('session-11')
    installBrainInjection({ logger: { info() {} } }, store, agent)

    const section = agent.sections[0]
    const context = agent.contexts[0]
    const head = section.text()

    writeFileSync(join(brain.root, BRAIN_FILE_NAME), '# Editor\n\nSpeak plainly.\n', 'utf8')

    assert.equal(section.text(), head, 'the head stays byte-identical')
    const tail = context.text()
    assert.match(tail, /<brain-update>/)
    assert.match(tail, /Speak plainly\./)
    assert.match(tail, /replaces the brain text that was injected/)
  })
})

test('a brain edited mid-session is written to the ledger', () => {
  withBrain(({ library, store, brain }) => {
    library.bindSession('session-12', brain.id)
    const agent = fakeAgent('session-12')
    installBrainInjection({ logger: { info() {} } }, store, agent)

    writeFileSync(join(brain.root, BRAIN_FILE_NAME), '# Editor\n\nSpeak plainly.\n', 'utf8')
    agent.contexts[0].text()

    const updates = store
      .listAudit({ sessionId: 'session-12' })
      .filter((entry) => entry.kind === 'inject.updated')
    assert.equal(updates.length, 1, 'the change is recorded')
    assert.match(updates[0].detail, /changed/)
  })
})
