/**
 * Host-half tests: the brain directory, the library rules and the audit trail.
 *
 * A brain is a directory, so most of these tests look at the disk: what a new
 * brain contains, what its git history looks like, and what the library refuses
 * to do.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// The bundle exports the plugin surface plus the pieces the tests need.
const {
  BRAIN_FILE_MAX_BYTES,
  BRAIN_FILE_NAME,
  BrainLibrary,
  BrainStore,
  META_FILE_NAME,
  openDatabase,
} = await import('../lib/index.js')

// The brain's own git history must not depend on the machine's git identity.
process.env.GIT_AUTHOR_NAME ??= 'dsh-agent-brain'
process.env.GIT_AUTHOR_EMAIL ??= 'brain@example.invalid'
process.env.GIT_COMMITTER_NAME ??= 'dsh-agent-brain'
process.env.GIT_COMMITTER_EMAIL ??= 'brain@example.invalid'

/** Run a test with an isolated library: its own database and its own home. */
function withLibrary(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, { root: join(directory, 'brains') })
  try {
    run(library, { directory, database, store })
  } finally {
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

/** The commit subjects of a brain's history. */
function gitLog(root) {
  try {
    return execFileSync('git', ['-C', root, 'log', '--format=%s'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
  } catch {
    return []
  }
}

test('a brain is a directory with an identity file, metadata and a git history', () => {
  withLibrary((library) => {
    const brain = library.createBrain({ name: 'Writing Assistant', description: 'drafts' })

    assert.equal(brain.name, 'Writing Assistant')
    assert.equal(brain.git, true, 'the brain directory is its own git repository')
    assert.ok(existsSync(join(brain.root, BRAIN_FILE_NAME)))
    assert.ok(existsSync(join(brain.root, META_FILE_NAME)))
    assert.ok(existsSync(join(brain.root, '.gitignore')))

    const meta = JSON.parse(readFileSync(join(brain.root, META_FILE_NAME), 'utf8'))
    assert.equal(meta.id, brain.id)
    assert.equal(meta.name, 'Writing Assistant')
    assert.equal(meta.description, 'drafts')

    assert.deepEqual(gitLog(brain.root), ['brain: initial state'])
  })
})

test('the identity file starts from the bilingual template', () => {
  withLibrary((library) => {
    const brain = library.createBrain({ name: '写作助手', description: '写稿' })
    const content = readFileSync(join(brain.root, BRAIN_FILE_NAME), 'utf8')

    assert.match(content, /^# 写作助手/m)
    assert.match(content, /## Identity \/ 身份/)
    assert.match(content, /## Rules \/ 必读/)
    assert.match(content, /## Preferences \/ 偏好/)
    assert.match(content, /## Taboos \/ 禁忌/)
    assert.match(content, /- Purpose: 写稿/)
  })
})

test('rewriting the identity file is a commit', () => {
  withLibrary((library) => {
    const brain = library.createBrain({ name: 'Editor', description: '' })
    library.updateBrainFile(brain.id, '# Editor\n\nAlways answer in English.\n')

    assert.deepEqual(gitLog(brain.root), [
      'brain: update BRAIN.md',
      'brain: initial state',
    ])
    assert.equal(
      readFileSync(join(brain.root, BRAIN_FILE_NAME), 'utf8'),
      '# Editor\n\nAlways answer in English.\n',
    )
  })
})

test('an oversized identity file is refused, not truncated', () => {
  withLibrary((library) => {
    const brain = library.createBrain({ name: 'Verbose', description: '' })
    const huge = 'x'.repeat(BRAIN_FILE_MAX_BYTES + 1)

    assert.throws(
      () => library.updateBrainFile(brain.id, huge),
      /over the limit/,
      'the library refuses the write',
    )
    assert.notEqual(
      readFileSync(join(brain.root, BRAIN_FILE_NAME), 'utf8').length,
      huge.length,
      'the file on disk is not the refused content',
    )
  })
})

test('a session carries at most one brain', () => {
  withLibrary((library) => {
    const first = library.createBrain({ name: 'First', description: '' })
    const second = library.createBrain({ name: 'Second', description: '' })

    const binding = library.bindSession('session-1', first.id)
    assert.equal(binding.brainId, first.id)

    assert.throws(
      () => library.bindSession('session-1', second.id),
      /Switching brains needs a new session/,
      'a running session cannot change its identity',
    )

    const same = library.bindSession('session-1', first.id)
    assert.equal(same.brainId, first.id, 'rebinding to the same brain is a no-op')

    assert.equal(library.unbindSession('session-1'), true)
    assert.equal(library.unbindSession('session-1'), false)
    assert.equal(library.bindSession('session-1', second.id).brainId, second.id)
  })
})

test('every decision lands in the audit trail', () => {
  withLibrary((library) => {
    const brain = library.createBrain({ name: 'Audited', description: '' })
    library.updateBrainFile(brain.id, '# Audited\n')
    library.bindSession('session-9', brain.id)
    library.unbindSession('session-9')

    const kinds = library.audit().map((entry) => entry.kind)
    for (const kind of ['brain.created', 'brain.updated', 'session.bound', 'session.unbound']) {
      assert.ok(kinds.includes(kind), `the trail records ${kind}`)
    }

    const filtered = library.audit({ brainId: brain.id })
    assert.ok(filtered.length > 0)
    assert.ok(filtered.every((entry) => entry.brainId === brain.id))
  })
})

test('the library counters follow the library', () => {
  withLibrary((library) => {
    assert.deepEqual(library.stats(), { brains: 0, bindings: 0, audit: 0 })

    const brain = library.createBrain({ name: 'Counted', description: '' })
    library.bindSession('session-2', brain.id)

    const stats = library.stats()
    assert.equal(stats.brains, 1)
    assert.equal(stats.bindings, 1)
    assert.ok(stats.audit >= 2)
  })
})
