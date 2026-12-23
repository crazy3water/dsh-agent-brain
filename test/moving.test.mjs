/**
 * Moving a brain, and telling the truth about where a memory came from.
 *
 * A brain is a directory; the library is a table of directories. These tests
 * pin the two ways that can go wrong and the two halves of the fix:
 *
 * - a directory that arrived without its row (copied to another machine), and
 * - a row whose directory is gone (deleted by hand);
 *
 * and, on the other side of the same coin, a memory whose origin points at a
 * conversation this machine does not have.
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BrainLibrary,
  BrainStore,
  SessionLocator,
  openDatabase,
} = await import('../lib/index.js')

/**
 * A library with its own database and its own home.
 *
 * The home is the directory the brain directories live under, so two libraries
 * with two homes are two machines.
 */
function withLibrary(run, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-moving-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, {
    root: join(directory, 'home'),
    ...(options.locator ? { locator: options.locator } : {}),
  })
  try {
    run(library, { directory, database, store, home: join(directory, 'home') })
  } finally {
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

/** A brain with one memory in it, proposed and then kept. */
function seedBrain(library, options = {}) {
  const brain = library.createBrain({
    name: options.name ?? 'Writer',
    description: 'drafts',
  })
  const proposal = library.addProposal(
    brain.id,
    {
      type: 'decision',
      title: 'The house style is British English',
      aliases: ['house style'],
      body: 'Drafts use British English throughout.',
      verification: 'read any draft',
      rationale: 'The user said so once and never said otherwise.',
    },
    { session: 'session-1', messages: [1, 2], at: new Date().toISOString() },
  )
  library.approveProposal(brain.id, proposal.id)
  return brain
}

test('a brain copied to this machine is found, and registered without being rewritten', () => {
  const targetDirectory = mkdtempSync(join(tmpdir(), 'agent-brain-target-'))
  try {
    // The copy: the whole directory, files and git history, as a user would
    // copy it with a file manager.
    const target = join(targetDirectory, 'home')
    mkdirSync(join(target, 'brain'), { recursive: true })

    withLibrary((source) => {
      const brain = seedBrain(source)
      const before = source.listMemories(brain.id)
      cpSync(brain.root, join(target, 'brain', brain.id), { recursive: true })

      const database = openDatabase({ path: join(targetDirectory, 'brain.db') })
      const library = new BrainLibrary(new BrainStore(database.db), { root: target })
      try {
        const scan = library.scanBrains()
        assert.equal(scan.unregistered.length, 1)
        assert.equal(scan.unregistered[0].id, brain.id)
        assert.equal(scan.unregistered[0].name, brain.name)

        const adopted = library.adoptBrains()
        assert.equal(adopted.registered.length, 1)
        assert.equal(adopted.registered[0].id, brain.id)

        // Registered, and the memories came with the directory.
        assert.equal(library.listBrains().length, 1)
        const after = library.listMemories(brain.id)
        assert.equal(after.length, before.length)
        assert.equal(after[0].title, before[0].title)
      } finally {
        database.close()
      }
    })
  } finally {
    rmSync(targetDirectory, { recursive: true, force: true })
  }
})

test('a brain the library knows but the disk lost is reported as missing', () => {
  withLibrary((library) => {
    const brain = seedBrain(library)
    const scan = library.scanBrains()
    assert.equal(scan.unregistered.length, 0)
    assert.equal(scan.missing.length, 0)
    assert.equal(scan.registered, 1)

    rmSync(brain.root, { recursive: true, force: true })
    const after = library.scanBrains()
    assert.equal(after.missing.length, 1)
    assert.equal(after.missing[0].id, brain.id)
  })
})

test('a brain travels as one archive, with its history, and comes back on another machine', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-archive-'))
  try {
    const archive = join(directory, 'writer.tar.gz')
    let memoryTitle = ''
    withLibrary((library) => {
      const brain = seedBrain(library)
      memoryTitle = library.listMemories(brain.id)[0].title
      const exported = library.exportBrain(brain.id, archive)
      assert.equal(exported.path, archive)
      assert.ok(existsSync(archive))
      assert.ok(exported.files > 0)
      assert.ok(exported.bytes > 0)
    })

    withLibrary((library) => {
      const restored = library.importBrain({ path: archive })
      assert.equal(restored.registered, true)
      assert.equal(restored.name, 'Writer')
      assert.ok(restored.files > 0)

      // The brain is here, with its memories.
      assert.equal(library.listBrains().length, 1)
      assert.equal(library.listMemories(restored.id)[0].title, memoryTitle)
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('an import never overwrites a brain that is already here', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-archive-'))
  try {
    const archive = join(directory, 'writer.tar.gz')
    withLibrary((library) => {
      const brain = seedBrain(library)
      library.exportBrain(brain.id, archive)
    })

    withLibrary((library) => {
      library.importBrain({ path: archive })
      assert.throws(() => library.importBrain({ path: archive }), /already|exists/i)
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('an import needs an archive that is really on this machine', () => {
  withLibrary((library) => {
    assert.throws(() => library.importBrain({ path: 'relative/path.tar.gz' }), /absolute/i)
    assert.throws(() => library.importBrain({ path: '/nowhere/at/all.tar.gz' }), /could not be read/i)
  })
})

test('a memory says where its origin stands, and only when this machine can answer', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-origin-'))
  try {
    // A machine whose conversations are still here.
    const sessions = join(directory, 'sessions')
    mkdirSync(join(sessions, '--project--', 'session-1'), { recursive: true })

    withLibrary(
      (library) => {
        const brain = seedBrain(library)
        const cards = library.listMemories(brain.id)
        assert.equal(cards.length, 1)
        assert.equal(cards[0].sourceState, 'local')
      },
      { locator: new SessionLocator({ root: sessions }) },
    )

    // The same brain, on a machine whose conversations are gone: the session
    // root is there, the conversation is not.
    const emptySessions = join(directory, 'empty-sessions')
    mkdirSync(emptySessions, { recursive: true })
    withLibrary(
      (library) => {
        const brain = seedBrain(library)
        const cards = library.listMemories(brain.id)
        assert.equal(cards[0].sourceState, 'missing')
      },
      { locator: new SessionLocator({ root: emptySessions }) },
    )

    // A machine that cannot be asked says nothing at all.
    withLibrary((library) => {
      const brain = seedBrain(library)
      const cards = library.listMemories(brain.id)
      assert.equal(cards[0].sourceState, undefined)
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a memory whose session root cannot be read is not accused of anything', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-origin-'))
  try {
    // A file where the session root should be: unreadable as a directory.
    const sessions = join(directory, 'sessions')
    writeFileSync(sessions, 'not a directory')

    withLibrary(
      (library) => {
        const brain = seedBrain(library)
        const cards = library.listMemories(brain.id)
        assert.equal(cards[0].sourceState, 'unknown')
      },
      { locator: new SessionLocator({ root: sessions }) },
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
