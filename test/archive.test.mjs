/**
 * The suitcase: how a brain directory travels between machines.
 *
 * The contract is strict on purpose. An archive is a file that somebody
 * else will unpack, possibly on a machine that is not this one, so the
 * format has to be one that GNU tar and BSD tar both understand, and the
 * extraction has to refuse anything that points outside the directory it
 * was told to write into. A brain that unpacks itself into `/etc` is not a
 * portable brain.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { createTarGz, extractTarGz, readTarGz, tarGzDirectory } = await import('../src/host/archive.ts')

/** A temporary directory that is thrown away after the test. */
function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-archive-'))
  try {
    run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** The gzip magic number: every archive starts with it. */
function isGzip(buffer) {
  return buffer[0] === 0x1f && buffer[1] === 0x8b
}

/** The raw tar stream inside a gzip archive, for format-level checks. */
async function rawTar(archive) {
  const { gunzipSync } = await import('node:zlib')
  return gunzipSync(archive)
}

/** The header blocks of a tar stream, as plain objects. */
function headers(tar) {
  const blocks = []
  let offset = 0
  while (offset + 512 <= tar.length) {
    const block = tar.subarray(offset, offset + 512)
    if (block.every((byte) => byte === 0)) break
    const size = Number.parseInt(block.toString('utf8', 124, 136).replace(/\0.*$/, '').trim() || '0', 8)
    blocks.push({
      typeflag: String.fromCharCode(block[156]),
      name: block.toString('utf8', 0, 100).replace(/\0.*$/, ''),
      prefix: block.toString('utf8', 345, 500).replace(/\0.*$/, ''),
    })
    // The payload of an entry follows its header, padded to a block.
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return blocks
}

test('an archive is a gzip stream', () => {
  const archive = createTarGz([{ path: 'a.txt', data: Buffer.from('a') }])
  assert.ok(isGzip(archive))
})

test('a file survives the round trip', () => {
  const archive = createTarGz([
    { path: 'INDEX.md', data: Buffer.from('# index\n'), mode: 0o644, mtime: 1700000000 },
    { path: 'memory/card.md', data: Buffer.from('# card\n'), mode: 0o600, mtime: 1700000001 },
  ])
  const entries = readTarGz(archive)
  assert.deepEqual(
    entries.map((entry) => entry.path),
    ['INDEX.md', 'memory/card.md'],
  )
  assert.equal(entries[0].data.toString(), '# index\n')
  assert.equal(entries[1].mode, 0o600)
  assert.equal(entries[1].mtime, 1700000001)
  assert.equal(entries[0].directory, false)
})

test('the entries come back in the order they were written', () => {
  const archive = createTarGz([
    { path: 'b.txt', data: Buffer.from('b') },
    { path: 'a.txt', data: Buffer.from('a') },
    { path: 'c.txt', data: Buffer.from('c') },
  ])
  assert.deepEqual(
    readTarGz(archive).map((entry) => entry.path),
    ['b.txt', 'a.txt', 'c.txt'],
  )
})

test('a directory is a directory and not an empty file', () => {
  const archive = createTarGz([
    { path: 'memory', data: Buffer.alloc(0), directory: true, mode: 0o750 },
    { path: 'memory/card.md', data: Buffer.from('card') },
  ])
  const entries = readTarGz(archive)
  assert.equal(entries[0].directory, true)
  assert.equal(entries[0].mode, 0o750)
  assert.equal(entries[0].data.length, 0)
  assert.equal(entries[1].directory, false)
})

test('a symlink stays a symlink', () => {
  const archive = createTarGz([
    { path: 'latest.md', data: Buffer.alloc(0), linkTarget: 'memory/2026-01-card.md' },
  ])
  const entries = readTarGz(archive)
  assert.equal(entries[0].linkTarget, 'memory/2026-01-card.md')
  assert.equal(entries[0].data.length, 0)
})

test('a path that does not fit in the header travels in a PAX header', async () => {
  // No separator to split on, and a second case too deep for any split.
  const long = `${'x'.repeat(120)}.md`
  const deep = `${'deep/'.repeat(90)}card.md`
  assert.ok(long.length > 100)
  assert.ok(deep.length > 256)

  for (const path of [long, deep]) {
    const archive = createTarGz([{ path, data: Buffer.from('long') }])

    const blocks = headers(await rawTar(archive))
    assert.equal(blocks[0].typeflag, 'x', 'the first header is the extended one')
    assert.equal(blocks[1].typeflag, '0', 'the file follows it')
    assert.equal(readTarGz(archive)[0].path, path)
  }
})

test('a path that fits is split into a name and a prefix', async () => {
  const path = `${'d'.repeat(60)}/${'n'.repeat(80)}.md`
  const archive = createTarGz([{ path, data: Buffer.from('split') }])

  const blocks = headers(await rawTar(archive))
  assert.equal(blocks[0].typeflag, '0', 'no extended header is needed')
  assert.equal(blocks[0].prefix, 'd'.repeat(60))
  assert.equal(readTarGz(archive)[0].path, path)
})

test('the same input always produces the same bytes', () => {
  const entries = [
    { path: 'memory/a.md', data: Buffer.from('a') },
    { path: 'memory/b.md', data: Buffer.from('b') },
  ]
  assert.ok(createTarGz(entries).equals(createTarGz(entries)))
})

test('extracting writes the tree back', () => {
  withDirectory((root) => {
    const archive = createTarGz([
      { path: 'INDEX.md', data: Buffer.from('# index\n'), mode: 0o644 },
      { path: 'memory', data: Buffer.alloc(0), directory: true, mode: 0o750 },
      { path: 'memory/card.md', data: Buffer.from('# card\n'), mode: 0o600 },
      { path: 'latest.md', data: Buffer.alloc(0), linkTarget: 'memory/card.md' },
    ])

    const target = join(root, 'out')
    const written = extractTarGz(archive, target)

    assert.deepEqual(written, ['INDEX.md', 'memory', 'memory/card.md', 'latest.md'])
    assert.equal(readFileSync(join(target, 'INDEX.md'), 'utf8'), '# index\n')
    assert.equal(readFileSync(join(target, 'memory', 'card.md'), 'utf8'), '# card\n')
    assert.equal(lstatSync(join(target, 'memory')).isDirectory(), true)
    assert.equal(lstatSync(join(target, 'memory', 'card.md')).mode & 0o777, 0o600)
    assert.equal(lstatSync(join(target, 'memory')).mode & 0o777, 0o750)
    assert.equal(readlinkSync(join(target, 'latest.md')), 'memory/card.md')
  })
})

test('extracting can drop the leading path components', () => {
  withDirectory((root) => {
    const archive = createTarGz([{ path: 'brain/INDEX.md', data: Buffer.from('# index\n') }])
    const target = join(root, 'out')
    const written = extractTarGz(archive, target, { strip: 1 })
    assert.deepEqual(written, ['INDEX.md'])
    assert.equal(readFileSync(join(target, 'INDEX.md'), 'utf8'), '# index\n')
  })
})

test('an entry that walks out of the target directory is refused', () => {
  withDirectory((root) => {
    const archive = createTarGz([{ path: '../escaped.md', data: Buffer.from('no') }])
    assert.throws(
      () => extractTarGz(archive, join(root, 'out')),
      (error) => error instanceof Error && /escapes the target directory/.test(error.message),
    )
    assert.equal(existsSync(join(root, 'escaped.md')), false)
  })
})

test('an entry that hides a walk deeper in the path is refused', () => {
  withDirectory((root) => {
    const archive = createTarGz([{ path: 'memory/../../escaped.md', data: Buffer.from('no') }])
    assert.throws(
      () => extractTarGz(archive, join(root, 'out')),
      (error) => error instanceof Error && /escapes the target directory/.test(error.message),
    )
  })
})

test('an absolute path is refused', () => {
  withDirectory((root) => {
    const archive = createTarGz([{ path: '/etc/passwd', data: Buffer.from('no') }])
    assert.throws(
      () => extractTarGz(archive, join(root, 'out')),
      (error) => error instanceof Error && /absolute paths/.test(error.message),
    )
  })
})

test('a broken archive says what is wrong with it', () => {
  assert.throws(
    () => readTarGz(Buffer.from('this is not a gzip stream')),
    (error) => error instanceof Error && /not a gzip archive/.test(error.message),
  )
  assert.throws(
    () => readTarGz(Buffer.alloc(0)),
    (error) => error instanceof Error && /not a gzip archive/.test(error.message),
  )
})

test('a damaged archive is refused rather than half-read', async () => {
  const { gzipSync, gunzipSync } = await import('node:zlib')

  assert.throws(
    () => readTarGz(gzipSync(Buffer.alloc(600, 0xff))),
    (error) => error instanceof Error && /checksum/.test(error.message),
  )

  // A tar file whose end-of-archive marker was cut off is not an empty
  // archive: it is half of one.
  const tar = gunzipSync(createTarGz([{ path: 'a.txt', data: Buffer.from('a') }]))
  assert.throws(
    () => readTarGz(gzipSync(tar.subarray(0, tar.length - 1024))),
    (error) => error instanceof Error && /truncated/.test(error.message),
  )
})

test('a directory packs as its contents, not as itself', () => {
  withDirectory((root) => {
    mkdirSync(join(root, 'brain', 'memory'), { recursive: true })
    writeFileSync(join(root, 'brain', 'INDEX.md'), '# index\n')
    writeFileSync(join(root, 'brain', '.rules'), 'keep me\n')
    writeFileSync(join(root, 'brain', 'memory', 'card.md'), '# card\n')

    const archive = tarGzDirectory(join(root, 'brain'))
    const paths = readTarGz(archive).map((entry) => entry.path)
    assert.deepEqual(paths, ['.rules', 'INDEX.md', 'memory', 'memory/card.md'])
    assert.equal(paths.some((path) => path.includes('brain')), false)
  })
})

test('a dot file is not dropped on the way out', () => {
  withDirectory((root) => {
    mkdirSync(join(root, 'brain'), { recursive: true })
    writeFileSync(join(root, 'brain', '.gitignore'), '*.db\n')
    const entries = readTarGz(tarGzDirectory(join(root, 'brain')))
    assert.deepEqual(
      entries.map((entry) => entry.path),
      ['.gitignore'],
    )
  })
})

test('a symlink is stored as a symlink and not followed', () => {
  withDirectory((root) => {
    mkdirSync(join(root, 'brain'), { recursive: true })
    mkdirSync(join(root, 'elsewhere'), { recursive: true })
    writeFileSync(join(root, 'elsewhere', 'secret.md'), 'secret\n')
    symlinkSync(join(root, 'elsewhere'), join(root, 'brain', 'link'))

    const entries = readTarGz(tarGzDirectory(join(root, 'brain')))
    assert.equal(entries.length, 1)
    assert.equal(entries[0].linkTarget, join(root, 'elsewhere'))
    assert.equal(entries[0].data.length, 0)
  })
})

test('a filter can exclude a whole directory', () => {
  withDirectory((root) => {
    mkdirSync(join(root, 'brain', 'memory'), { recursive: true })
    mkdirSync(join(root, 'brain', 'tmp'), { recursive: true })
    writeFileSync(join(root, 'brain', 'INDEX.md'), '# index\n')
    writeFileSync(join(root, 'brain', 'memory', 'card.md'), '# card\n')
    writeFileSync(join(root, 'brain', 'tmp', 'scratch.md'), 'scratch\n')

    const archive = tarGzDirectory(join(root, 'brain'), {
      filter: (path) => path !== 'tmp',
    })
    assert.deepEqual(
      readTarGz(archive).map((entry) => entry.path),
      ['INDEX.md', 'memory', 'memory/card.md'],
    )
  })
})

test('a directory that does not exist packs to an empty archive', () => {
  withDirectory((root) => {
    const archive = tarGzDirectory(join(root, 'nothing-here'))
    assert.ok(isGzip(archive))
    assert.deepEqual(readTarGz(archive), [])
  })
})

test('GNU tar can read and unpack what this module writes', (t) => {
  const tar = '/usr/bin/tar'
  if (!existsSync(tar)) {
    t.skip('tar is not installed on this machine')
    return
  }
  withDirectory((root) => {
    mkdirSync(join(root, 'brain', 'memory'), { recursive: true })
    writeFileSync(join(root, 'brain', 'INDEX.md'), '# index\n')
    writeFileSync(join(root, 'brain', 'memory', 'card.md'), '# card\n')
    writeFileSync(join(root, 'brain', `${'x'.repeat(120)}.md`), 'long\n')

    const archivePath = join(root, 'brain.tar.gz')
    writeFileSync(archivePath, tarGzDirectory(join(root, 'brain')))

    const listing = execFileSync(tar, ['-tzf', archivePath], { encoding: 'utf8' })
    assert.match(listing, /INDEX\.md/)
    assert.match(listing, /memory\/card\.md/)
    assert.match(listing, new RegExp(`x{120}\\.md`))

    const target = join(root, 'out')
    mkdirSync(target)
    execFileSync(tar, ['-xzf', archivePath, '-C', target])
    assert.equal(readFileSync(join(target, 'INDEX.md'), 'utf8'), '# index\n')
    assert.equal(readFileSync(join(target, 'memory', 'card.md'), 'utf8'), '# card\n')
    assert.equal(readFileSync(join(target, `${'x'.repeat(120)}.md`), 'utf8'), 'long\n')
  })
})
