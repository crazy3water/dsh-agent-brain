/**
 * The live picture of the brains that are reaching the model.
 *
 * The ledger says what happened; the registry says what is true. These tests
 * hold the two against each other: a session can be bound to a brain and still
 * not be carrying it, and nothing else in the plugin would say so.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BrainLibrary,
  BrainStore,
  InjectionRegistry,
  installBrainInjection,
  openDatabase,
} = await import('../lib/index.js')

/** Run a test with an isolated library and an isolated registry. */
function withLibrary(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-inject-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const injections = new InjectionRegistry()
  const library = new BrainLibrary(store, {
    root: join(directory, 'brains'),
    injections,
  })
  try {
    run(library, { store, injections, directory })
  } finally {
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

/** The system prompt the session committed, with or without the brain. */
function committedPrompt(text) {
  return { message: { content: [{ type: 'text', text }] } }
}

/**
 * An agent that records what the plugin installs and can fire session events.
 *
 * The shape of `emit` matters: the watcher listens on `session/event` and
 * expects the session and the event as two arguments.
 */
function fakeAgent(sessionId) {
  const sections = []
  const contexts = []
  const listeners = new Map()
  return {
    id: 'agent-1',
    session: { id: sessionId },
    sections,
    contexts,
    disposed: false,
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
        return { dispose() {} }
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

test('an installed injection is healthy until something says otherwise', () => {
  const registry = new InjectionRegistry()

  registry.installed({
    sessionId: 'session-1',
    brainId: 'brain-1',
    bytes: 512,
    injectedAt: 1000,
  })

  const record = registry.get('session-1')
  assert.equal(record.healthy, true)
  assert.equal(record.bytes, 512)
  assert.equal(record.reason, undefined)
  assert.equal(registry.size, 1)
})

test('a session whose prompt lost the brain says so', () => {
  const registry = new InjectionRegistry()
  registry.installed({
    sessionId: 'session-2',
    brainId: 'brain-1',
    bytes: 512,
    injectedAt: 1000,
  })

  registry.observed('session-2', { section: false, context: true })

  const record = registry.get('session-2')
  assert.equal(record.healthy, false)
  assert.equal(record.reason, 'takeover')
})

test('a session whose context channel died says so too', () => {
  const registry = new InjectionRegistry()
  registry.installed({
    sessionId: 'session-3',
    brainId: 'brain-1',
    bytes: 512,
    injectedAt: 1000,
  })

  registry.observed('session-3', { section: true, context: false })

  assert.equal(registry.get('session-3').reason, 'context-lost')
})

test('a recovered session is healthy again and forgets the old reason', () => {
  const registry = new InjectionRegistry()
  registry.installed({
    sessionId: 'session-4',
    brainId: 'brain-1',
    bytes: 512,
    injectedAt: 1000,
  })
  registry.observed('session-4', { section: false, context: true })
  registry.observed('session-4', { section: true, context: true })

  const record = registry.get('session-4')
  assert.equal(record.healthy, true)
  assert.equal(record.reason, undefined)
})

test('a released injection is gone', () => {
  const registry = new InjectionRegistry()
  registry.installed({
    sessionId: 'session-5',
    brainId: 'brain-1',
    bytes: 512,
    injectedAt: 1000,
  })

  registry.released('session-5')

  assert.equal(registry.get('session-5'), undefined)
  assert.equal(registry.size, 0)
})

test('the status of a bound session says what the model is actually getting', () => {
  withLibrary((library, { store, injections }) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-live', brain.id)

    injections.installed({
      sessionId: 'session-live',
      brainId: brain.id,
      bytes: 321,
      injectedAt: 4242,
    })

    const [status] = library.injectionStatus()
    assert.equal(status.sessionId, 'session-live')
    assert.equal(status.brainId, brain.id)
    assert.equal(status.brainName, 'Editor')
    assert.equal(status.injected, true)
    assert.equal(status.bytes, 321)
    assert.equal(status.injectedAt, 4242)
    assert.equal(status.reason, undefined)
  })
})

test('a session that injected once and stopped is not carrying anything now', () => {
  withLibrary((library, { store }) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-gone', brain.id)
    store.appendAudit({
      kind: 'inject',
      brainId: brain.id,
      sessionId: 'session-gone',
      actor: 'system',
    })

    const [status] = library.injectionStatus()
    assert.equal(status.injected, false)
    assert.equal(status.reason, 'not-running')
  })
})

test('a session the brain never reached says exactly that', () => {
  withLibrary((library) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-never', brain.id)

    const [status] = library.injectionStatus()
    assert.equal(status.injected, false)
    assert.equal(status.reason, 'never-installed')
  })
})

test('a session the brain failed to reach keeps the failure', () => {
  withLibrary((library, { store }) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-failed', brain.id)
    store.appendAudit({
      kind: 'inject.absent',
      brainId: brain.id,
      sessionId: 'session-failed',
      actor: 'system',
      detail: 'the brain could not be installed',
    })

    const [status] = library.injectionStatus()
    assert.equal(status.injected, false)
    assert.equal(status.reason, 'install-failed')
  })
})

test('the last thing that happened is the reason that is reported', () => {
  withLibrary((library, { store }) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-order', brain.id)
    store.appendAudit({ kind: 'inject', brainId: brain.id, sessionId: 'session-order' })
    store.appendAudit({
      kind: 'inject.takeover',
      brainId: brain.id,
      sessionId: 'session-order',
    })

    const [status] = library.injectionStatus()
    assert.equal(status.reason, 'takeover')
  })
})

test('the installation tells the host what it put in', () => {
  withLibrary((library, { store }) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-hook', brain.id)

    const seen = []
    const agent = fakeAgent('session-hook')

    installBrainInjection(
      { logger: { info() {} } },
      store,
      agent,
      {
        onInstalled: (info) => seen.push(info),
      },
    )

    assert.equal(seen.length, 1, 'the host is told what went in')
    assert.equal(seen[0].sessionId, 'session-hook')
    assert.equal(seen[0].brainId, brain.id)
    assert.ok(seen[0].bytes > 0, 'the size of the brain is reported')
    assert.ok(seen[0].injectedAt > 0, 'the time of the installation is reported')
  })
})

test('the watcher tells the host when the prompt drops the brain', () => {
  withLibrary((library, { store, injections }) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-watch', brain.id)

    const listeners = new Map()
    const agent = fakeAgent('session-watch')

    installBrainInjection(
      { logger: { info() {} } },
      store,
      agent,
      {
        onInstalled: (info) => injections.installed(info),
        onChannelState: (state) => injections.observed('session-watch', state),
      },
    )

    agent.emit('system/message', committedPrompt('You are a deployment persona.'))

    const record = injections.get('session-watch')
    assert.equal(record.healthy, false)
    assert.equal(record.reason, 'takeover')

    const [status] = library.injectionStatus()
    assert.equal(status.injected, false)
    assert.equal(status.reason, 'takeover')
  })
})

test('a brain edited mid-session is announced to the host', () => {
  withLibrary((library, { store, injections }) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.bindSession('session-edited', brain.id)

    const agent = fakeAgent('session-edited')
    installBrainInjection(
      { logger: { info() {} } },
      store,
      agent,
      {
        onInstalled: (info) => injections.installed(info),
        onUpdated: (info) => injections.updated(info.sessionId, info.changedAt),
      },
    )

    writeFileSync(
      join(brain.root, 'BRAIN.md'),
      '# Editor\n\nSpeak plainly.\n',
      'utf8',
    )
    agent.contexts[0].text()

    const record = injections.get('session-edited')
    assert.ok(record.updatedAt > 0, 'the host knows the file moved')

    const [status] = library.injectionStatus()
    assert.equal(status.updatedAt, record.updatedAt)
  })
})
