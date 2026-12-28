/**
 * The IPC bridge between the browser panel and the host.
 *
 * The panel never touches the database; it posts JSON to the routes under
 * `/api/dsh-agent-brain/*`. These tests pin the envelope, the error codes and
 * the rule that a session can only be bound to one brain.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  API_BASE,
  BrainLibrary,
  BrainStore,
  openDatabase,
  registerIpcRoutes,
} = await import('../lib/index.js')

/** A host context that records the registered routes. */
function fakeContext() {
  const routes = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(execute) {
      const disposer = execute()
      return () => {
        if (typeof disposer === 'function') disposer()
      }
    },
    connection: {
      fetch: {
        register(definition) {
          routes.set(definition.path, definition)
          return () => routes.delete(definition.path)
        },
      },
    },
  }
  return { ctx, routes }
}

/** A library, its routes and a helper that posts JSON to a route. */
async function withRoutes(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-ipc-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, {
    root: join(directory, 'brains'),
    databasePath: join(directory, 'brain.db'),
    ledgerDir: join(directory, 'ledger'),
  })
  const { ctx, routes } = fakeContext()
  const bound = []
  registerIpcRoutes(ctx, library, { onSessionBound: (sessionId) => bound.push(sessionId) })

  async function post(route, body) {
    const definition = routes.get(`${API_BASE}/${route}`)
    assert.ok(definition, `the route ${route} is registered`)
    const request = new Request(`http://localhost${definition.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const response = await definition.fetch(request)
    return { status: response.status, payload: await response.json() }
  }

  try {
    await run({ library, store, post, bound, routes, directory })
  } finally {
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

test('every route lives under the plugin prefix', async () => {
  await withRoutes(({ routes }) => {
    const paths = [...routes.keys()].sort()
    assert.deepEqual(paths, [
      '/api/dsh-agent-brain/adopt-brains',
      '/api/dsh-agent-brain/approve-proposal',
      '/api/dsh-agent-brain/audit',
      '/api/dsh-agent-brain/bind-session',
      '/api/dsh-agent-brain/client-log',
      '/api/dsh-agent-brain/create-brain',
      '/api/dsh-agent-brain/dream',
      '/api/dsh-agent-brain/dream-plan',
      '/api/dsh-agent-brain/export-brain',
      '/api/dsh-agent-brain/export-ledger',
      '/api/dsh-agent-brain/get-brain',
      '/api/dsh-agent-brain/import-brain',
      '/api/dsh-agent-brain/injection-status',
      '/api/dsh-agent-brain/list-brains',
      '/api/dsh-agent-brain/list-cards',
      '/api/dsh-agent-brain/list-proposals',
      '/api/dsh-agent-brain/projection',
      '/api/dsh-agent-brain/reject-proposal',
      '/api/dsh-agent-brain/scan-brains',
      '/api/dsh-agent-brain/session-binding',
      '/api/dsh-agent-brain/state',
      '/api/dsh-agent-brain/unbind-session',
      '/api/dsh-agent-brain/update-brain-file',
    ])
  })
})

test('the state route reports the library counters', async () => {
  await withRoutes(async ({ post }) => {
    const { status, payload } = await post('state', {})
    assert.equal(status, 200)
    assert.equal(payload.ok, true)
    assert.equal(payload.value.enabled, true)
    assert.equal(payload.value.brains, 0)
  })
})

test('a brain is created, listed and read back', async () => {
  await withRoutes(async ({ post }) => {
    const created = await post('create-brain', { name: 'Editor', description: 'drafts' })
    assert.equal(created.status, 200)
    const brain = created.payload.value.brain
    assert.equal(brain.name, 'Editor')
    assert.equal(brain.git, true)

    const listed = await post('list-brains', {})
    assert.equal(listed.payload.value.brains.length, 1)

    const fetched = await post('get-brain', { id: brain.id })
    assert.equal(fetched.payload.value.brain.id, brain.id)
    assert.match(fetched.payload.value.brain.content, /Identity \/ 身份/)
  })
})

test('the identity file is written through the route', async () => {
  await withRoutes(async ({ post }) => {
    const created = await post('create-brain', { name: 'Editor' })
    const id = created.payload.value.brain.id

    const updated = await post('update-brain-file', {
      id,
      content: '# Editor\n\nAnswer in one sentence.\n',
    })
    assert.equal(updated.status, 200)
    assert.match(updated.payload.value.brain.content, /Answer in one sentence\./)
  })
})

test('a session is bound, and binding it twice to another brain is refused', async () => {
  await withRoutes(async ({ post, bound }) => {
    const first = (await post('create-brain', { name: 'First' })).payload.value.brain
    const second = (await post('create-brain', { name: 'Second' })).payload.value.brain

    const bind = await post('bind-session', { sessionId: 'session-1', brainId: first.id })
    assert.equal(bind.status, 200)
    assert.equal(bind.payload.value.binding.brainId, first.id)
    assert.deepEqual(bound, ['session-1'], 'the host is told to install the injection')

    const conflict = await post('bind-session', { sessionId: 'session-1', brainId: second.id })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.payload.ok, false)
    assert.equal(conflict.payload.error.code, 'brain/already-bound')
    assert.match(conflict.payload.error.message, /Switching brains needs a new session/)

    const lookup = await post('session-binding', { sessionId: 'session-1' })
    assert.equal(lookup.payload.value.binding.brainId, first.id)
    assert.equal(lookup.payload.value.brain.id, first.id)

    const unbind = await post('unbind-session', { sessionId: 'session-1' })
    assert.equal(unbind.payload.value.removed, true)

    const after = await post('session-binding', { sessionId: 'session-1' })
    assert.equal(after.payload.value.binding, null)
    assert.equal(after.payload.value.brain, null)
  })
})

test('the audit route can be filtered', async () => {
  await withRoutes(async ({ post }) => {
    const brain = (await post('create-brain', { name: 'Audited' })).payload.value.brain
    await post('bind-session', { sessionId: 'session-7', brainId: brain.id })

    const all = await post('audit', {})
    assert.ok(all.payload.value.entries.length >= 2)

    const filtered = await post('audit', { sessionId: 'session-7' })
    assert.ok(filtered.payload.value.entries.length >= 1)
    assert.ok(filtered.payload.value.entries.every((entry) => entry.sessionId === 'session-7'))
  })
})

test('the audit route says how many records there are behind the page', async () => {
  await withRoutes(async ({ post }) => {
    const brain = (await post('create-brain', { name: 'Counted' })).payload.value.brain
    for (let index = 0; index < 5; index += 1) {
      await post('bind-session', { sessionId: `session-${index}`, brainId: brain.id })
    }

    const page = await post('audit', { limit: 2 })
    assert.equal(page.payload.value.entries.length, 2)
    assert.ok(page.payload.value.total > 2, 'the total counts what the page does not show')
  })
})

test('the ledger is written out one file per month', async () => {
  await withRoutes(async ({ post, directory }) => {
    const brain = (await post('create-brain', { name: 'Written' })).payload.value.brain
    await post('bind-session', { sessionId: 'session-1', brainId: brain.id })

    const exported = await post('export-ledger', {})
    assert.equal(exported.status, 200)
    assert.ok(exported.payload.value.files.length >= 1)
    assert.equal(exported.payload.value.dir, join(directory, 'ledger'))

    const months = exported.payload.value.files
    for (const file of months) {
      assert.match(file, /^\d{4}-\d{2}\.jsonl$/, 'a month is one file')
    }

    const written = readFileSync(join(directory, 'ledger', months[0]), 'utf8')
    const records = written
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
    assert.ok(records.length >= 1)
    assert.ok(records.every((record) => typeof record.kind === 'string'))
  })
})

test('the dream routes report a plan before they change anything', async () => {
  await withRoutes(async ({ post }) => {
    const brain = (await post('create-brain', { name: 'Dreamer' })).payload.value.brain

    const plan = await post('dream-plan', { brainId: brain.id })
    assert.equal(plan.status, 200)
    assert.equal(plan.payload.ok, true)
    assert.deepEqual(plan.payload.value.demotions, [])
    assert.deepEqual(plan.payload.value.amendments, [])

    const dream = await post('dream', { brainId: brain.id })
    assert.equal(dream.status, 200)
    assert.equal(dream.payload.value.committed, false, 'a brain with nothing to dream about stays as it is')
    assert.match(dream.payload.value.notes.join(' '), /Nothing to dream about/)
  })
})

test('a dream for a brain that does not exist is refused', async () => {
  await withRoutes(async ({ post }) => {
    const plan = await post('dream-plan', { brainId: 'nope' })
    assert.equal(plan.status, 404)
    assert.equal(plan.payload.error.code, 'brain/not-found')
  })
})

test('the moving routes scan, adopt, export and import', async () => {
  await withRoutes(async ({ post, directory }) => {
    const brain = (await post('create-brain', { name: 'Portable' })).payload.value.brain

    const scan = await post('scan-brains', {})
    assert.equal(scan.status, 200)
    assert.equal(scan.payload.value.registered, 1)
    assert.deepEqual(scan.payload.value.unregistered, [])
    assert.deepEqual(scan.payload.value.missing, [])

    const adopted = await post('adopt-brains', {})
    assert.equal(adopted.status, 200)
    assert.deepEqual(adopted.payload.value.registered, [])

    const archive = join(directory, 'portable.tar.gz')
    const exported = await post('export-brain', { id: brain.id, path: archive })
    assert.equal(exported.status, 200)
    assert.equal(exported.payload.value.path, archive)
    assert.ok(exported.payload.value.files > 0)

    // Restored under another name, it becomes a second brain.
    const imported = await post('import-brain', { path: archive, id: 'portable-copy' })
    assert.equal(imported.status, 200)
    assert.equal(imported.payload.value.id, 'portable-copy')
    assert.equal(imported.payload.value.registered, true)

    const listed = await post('list-brains', {})
    assert.equal(listed.payload.value.brains.length, 2)
  })
})

test('an import without an archive is refused with a stable code', async () => {
  await withRoutes(async ({ post }) => {
    const refused = await post('import-brain', {})
    assert.equal(refused.status, 400)
    assert.equal(refused.payload.error.code, 'dsh-agent-brain/bad-request')
  })
})

test('the panel can ask whether the sessions are carrying their brain', async () => {
  await withRoutes(async ({ post, library }) => {
    const created = await post('create-brain', { name: 'Editor', description: '' })
    const brainId = created.payload.value.brain.id
    const bound = await post('bind-session', { sessionId: 'session-status', brainId })
    assert.equal(bound.status, 200)

    const status = await post('injection-status', {})
    assert.equal(status.status, 200)
    assert.equal(status.payload.value.sessions.length, 1)
    assert.equal(status.payload.value.sessions[0].sessionId, 'session-status')
    assert.equal(status.payload.value.sessions[0].brainId, brainId)
    assert.equal(status.payload.value.sessions[0].injected, false)
    assert.equal(status.payload.value.sessions[0].reason, 'never-installed')
  })
})

test('bad input is refused with a stable code', async () => {
  await withRoutes(async ({ post, routes }) => {
    const missingName = await post('create-brain', {})
    assert.equal(missingName.status, 400)
    assert.equal(missingName.payload.error.code, 'dsh-agent-brain/bad-request')
    assert.match(missingName.payload.error.message, /name must be a non-empty string/)

    const missingBrain = await post('get-brain', { id: 'nope' })
    assert.equal(missingBrain.status, 404)
    assert.equal(missingBrain.payload.error.code, 'brain/not-found')

    const definition = routes.get(`${API_BASE}/state`)
    const broken = await definition.fetch(
      new Request(`http://localhost${definition.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not json',
      }),
    )
    assert.equal(broken.status, 400)
    assert.equal((await broken.json()).error.code, 'dsh-agent-brain/bad-json')
  })
})
