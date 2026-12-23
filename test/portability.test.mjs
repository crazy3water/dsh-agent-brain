/**
 * Portability: finding a brain that the database does not know about, and
 * moving a brain from one machine to another.
 *
 * A brain is a directory, so the two things that can go wrong are the
 * opposite ones: the directory is there and the database has never heard of
 * it, or the database still lists it and the directory is gone. And moving
 * the directory has to move the history with it, because the history is
 * where the decisions were made.
 *
 * The archive is also the one place where a stranger's file gets unpacked
 * onto this machine, so the refusal to write outside the target directory is
 * part of the contract, not an afterthought.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { PortabilityError, discoverBrains, packBrain, restoreBrain } = await import('../lib/index.js')
// The tar helpers are not part of the plugin's public surface: the tests
// borrow them to build archives the plugin would never write.
const { createTarGz, readTarGz } = await import('../src/host/archive.ts')

// The brain's own git history must not depend on the machine's git identity.
process.env.GIT_AUTHOR_NAME ??= 'dsh-agent-brain'
process.env.GIT_AUTHOR_EMAIL ??= 'brain@example.invalid'
process.env.GIT_COMMITTER_NAME ??= 'dsh-agent-brain'
process.env.GIT_COMMITTER_EMAIL ??= 'brain@example.invalid'

/** Run a test with a temporary directory that is thrown away afterwards. */
function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-portability-'))
  try {
    run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * Put a brain on disk.
 *
 * The options say what is missing, so that a test can build the brain that
 * the plugin is supposed to cope with: one without metadata, one without a
 * git history.
 */
function makeBrain(root, id, options = {}) {
  const directory = join(root, id)
  mkdirSync(join(directory, 'memory'), { recursive: true })
  mkdirSync(join(directory, 'proposals'), { recursive: true })
  writeFileSync(join(directory, 'BRAIN.md'), '# Brain\n')
  writeFileSync(join(directory, 'INDEX.md'), '# index\n')
  writeFileSync(join(directory, 'memory', 'card.md'), '# card\n')

  if (options.meta !== false) {
    const meta = {
      id,
      name: 'Brain',
      description: 'a brain',
      createdAt: 1700000000,
      version: 1,
    }
    writeFileSync(join(directory, 'brain.json'), `${JSON.stringify(meta, null, 2)}\n`)
  }
  if (options.meta === 'broken') {
    writeFileSync(join(directory, 'brain.json'), '{ this is not json\n')
  }

  if (options.git) {
    execFileSync('git', ['init', '-q', directory], { stdio: 'ignore' })
    execFileSync('git', ['-C', directory, 'add', '-A'], { stdio: 'ignore' })
    execFileSync('git', ['-C', directory, 'commit', '-q', '-m', 'brain: initial state'], {
      stdio: 'ignore',
    })
  }

  return directory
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

/** The paths inside an archive on disk. */
function archivePaths(archive) {
  return readTarGz(readFileSync(archive)).map((entry) => entry.path)
}

test('a brain on disk that the database does not know about is discovered', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const directory = makeBrain(brains, 'writer-abc123')

    const report = discoverBrains({ root: brains, known: [] })

    assert.equal(report.unregistered.length, 1)
    assert.equal(report.unregistered[0].id, 'writer-abc123')
    assert.equal(report.unregistered[0].root, directory)
    assert.equal(report.unregistered[0].looksLikeBrain, true)
    assert.equal(report.unregistered[0].meta?.name, 'Brain')
    assert.equal(report.unregistered[0].meta?.version, 1)
    assert.equal(report.missing.length, 0)
  })
})

test('a registered brain is not reported as unregistered', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const directory = makeBrain(brains, 'writer-abc123')

    const report = discoverBrains({
      root: brains,
      known: [{ id: 'writer-abc123', root: directory, name: 'Brain' }],
    })

    assert.deepEqual(report.unregistered, [])
    assert.deepEqual(report.missing, [])
  })
})

test('a brain the database knows under a different id is still unregistered', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    makeBrain(brains, 'writer-abc123')

    const report = discoverBrains({
      root: brains,
      known: [{ id: 'writer-xyz789', root: join(brains, 'writer-abc123'), name: 'Brain' }],
    })

    assert.equal(report.unregistered.length, 1)
    assert.equal(report.unregistered[0].id, 'writer-abc123')
  })
})

test('a registered brain whose directory was deleted is reported as missing', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const gone = join(brains, 'gone-xyz789')

    const report = discoverBrains({
      root: brains,
      known: [{ id: 'gone-xyz789', root: gone, name: 'Gone' }],
    })

    assert.deepEqual(report.unregistered, [])
    assert.deepEqual(report.missing, [{ id: 'gone-xyz789', root: gone, name: 'Gone' }])
  })
})

test('a directory that is not a brain is ignored', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(join(brains, 'not-a-brain'), { recursive: true })
    writeFileSync(join(brains, 'not-a-brain', 'notes.txt'), 'hello\n')

    const report = discoverBrains({ root: brains, known: [] })

    assert.deepEqual(report.unregistered, [])
  })
})

test('a brain.json that does not parse is discovered without metadata', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    makeBrain(brains, 'broken', { meta: 'broken' })

    const report = discoverBrains({ root: brains, known: [] })

    assert.equal(report.unregistered.length, 1)
    assert.equal(report.unregistered[0].id, 'broken')
    assert.equal(report.unregistered[0].looksLikeBrain, true)
    assert.equal(report.unregistered[0].meta, undefined)
  })
})

test('a brain with only an identity file is discovered', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    makeBrain(brains, 'half-written', { meta: false })

    const report = discoverBrains({ root: brains, known: [] })

    assert.equal(report.unregistered.length, 1)
    assert.equal(report.unregistered[0].meta, undefined)
  })
})

test('a packed brain carries its files and its git history', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const directory = makeBrain(brains, 'writer-abc123', { git: true })
    const archive = join(root, 'writer-abc123.tar.gz')

    const result = packBrain({ root: directory, target: archive })

    assert.equal(result.path, archive)
    assert.ok(result.bytes > 0, 'the archive has content')
    assert.equal(result.files > 0, true)
    assert.ok(existsSync(archive))

    const paths = archivePaths(archive)
    assert.ok(paths.includes('writer-abc123/BRAIN.md'))
    assert.ok(paths.includes('writer-abc123/brain.json'))
    assert.ok(paths.includes('writer-abc123/INDEX.md'))
    assert.ok(paths.includes('writer-abc123/memory/card.md'))
    assert.ok(
      paths.some((path) => path.startsWith('writer-abc123/.git/')),
      'the git history travels with the brain',
    )
  })
})

test('a packed brain can leave its git history behind', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const directory = makeBrain(brains, 'writer-abc123', { git: true })
    const archive = join(root, 'writer-abc123.tar.gz')

    packBrain({ root: directory, target: archive, includeGit: false })

    const paths = archivePaths(archive)
    assert.ok(paths.includes('writer-abc123/BRAIN.md'))
    assert.equal(
      paths.some((path) => path.includes('.git')),
      false,
      'the .git directory is left out',
    )
  })
})

test('packing a directory that does not exist is refused', () => {
  withDirectory((root) => {
    assert.throws(
      () => packBrain({ root: join(root, 'nothing'), target: join(root, 'out.tar.gz') }),
      (error) => error instanceof PortabilityError && error.code === 'brain/missing',
    )
  })
})

test('a packed brain can be restored on another machine', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const directory = makeBrain(brains, 'writer-abc123', { git: true })
    const archive = join(root, 'writer-abc123.tar.gz')
    packBrain({ root: directory, target: archive })

    // The machine that lost the brain no longer has the directory.
    rmSync(directory, { recursive: true, force: true })

    const restored = restoreBrain({ archive: readFileSync(archive), root: brains })

    assert.equal(restored.id, 'writer-abc123')
    assert.equal(restored.root, join(brains, 'writer-abc123'))
    assert.ok(restored.files > 0)
    assert.equal(readFileSync(join(restored.root, 'BRAIN.md'), 'utf8'), '# Brain\n')
    assert.equal(readFileSync(join(restored.root, 'memory', 'card.md'), 'utf8'), '# card\n')
    assert.ok(existsSync(join(restored.root, '.git')), 'the history is back')
    assert.deepEqual(gitLog(restored.root), ['brain: initial state'])
  })
})

test('a brain can be restored under another id', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const directory = makeBrain(brains, 'writer-abc123')
    const archive = join(root, 'writer-abc123.tar.gz')
    packBrain({ root: directory, target: archive })

    const restored = restoreBrain({
      archive: readFileSync(archive),
      root: brains,
      id: 'copy-of-writer',
    })

    assert.equal(restored.id, 'copy-of-writer')
    assert.equal(restored.root, join(brains, 'copy-of-writer'))
    assert.ok(existsSync(join(restored.root, 'BRAIN.md')))
  })
})

test('restoring over an existing brain is refused unless the caller says so', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const directory = makeBrain(brains, 'writer-abc123')
    const archive = join(root, 'writer-abc123.tar.gz')
    packBrain({ root: directory, target: archive })
    const bytes = readFileSync(archive)
    rmSync(directory, { recursive: true, force: true })

    restoreBrain({ archive: bytes, root: brains })

    assert.throws(
      () => restoreBrain({ archive: bytes, root: brains }),
      (error) => error instanceof PortabilityError && error.code === 'brain/exists',
    )

    // A file that the old brain had and the new one does not.
    writeFileSync(join(brains, 'writer-abc123', 'stray.md'), 'stray\n')

    const forced = restoreBrain({ archive: bytes, root: brains, overwrite: true })
    assert.equal(forced.id, 'writer-abc123')
    assert.equal(existsSync(join(forced.root, 'stray.md')), false, 'the old brain is replaced')
    assert.ok(existsSync(join(forced.root, 'BRAIN.md')))
  })
})

test('an archive that does not contain a brain is refused', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const archive = createTarGz([{ path: 'notes/readme.md', data: Buffer.from('hello\n') }])

    assert.throws(
      () => restoreBrain({ archive, root: brains }),
      (error) => error instanceof PortabilityError && error.code === 'brain/not-a-brain',
    )
    assert.equal(existsSync(join(brains, 'notes')), false, 'the half brain is cleaned up')
  })
})

test('an archive with an absolute path is refused and writes nothing', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const archive = createTarGz([
      { path: 'brain/brain.json', data: Buffer.from('{"id":"brain"}') },
      { path: '/etc/dsh-agent-brain-escape.md', data: Buffer.from('no\n') },
    ])

    assert.throws(
      () => restoreBrain({ archive, root: brains }),
      (error) => error instanceof PortabilityError && error.code === 'brain/bad-archive',
    )
    assert.equal(existsSync('/etc/dsh-agent-brain-escape.md'), false)
    assert.equal(existsSync(join(root, 'dsh-agent-brain-escape.md')), false)
  })
})

test('an archive that walks out of the target directory is refused', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })
    const archive = createTarGz([
      { path: 'brain/brain.json', data: Buffer.from('{"id":"brain"}') },
      { path: 'brain/../../escaped.md', data: Buffer.from('no\n') },
    ])

    assert.throws(
      () => restoreBrain({ archive, root: brains }),
      (error) => error instanceof PortabilityError && error.code === 'brain/bad-archive',
    )
    assert.equal(existsSync(join(root, 'escaped.md')), false)
    assert.equal(existsSync(join(brains, 'escaped.md')), false)
  })
})

test('an archive that is not a gzip stream is refused', () => {
  withDirectory((root) => {
    const brains = join(root, 'brains')
    mkdirSync(brains, { recursive: true })

    assert.throws(
      () => restoreBrain({ archive: Buffer.from('this is not an archive'), root: brains }),
      (error) => error instanceof PortabilityError && error.code === 'brain/bad-archive',
    )
  })
})
