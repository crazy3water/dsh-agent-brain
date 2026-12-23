/**
 * Provenance: does the conversation a memory came from still exist here?
 *
 * The rule these tests pin: a card may be told that its origin is gone, but
 * only when the machine can actually be asked. A machine that has no session
 * root, and a card that has no session id, both say "unknown" — never
 * "missing", because an unknown is not evidence against a card.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  SessionLocator,
  decodeSessionSegment,
  encodeSessionSegment,
  resolveSessionRoot,
  sourceOrigin,
} = await import('../lib/index.js')

/** A temporary directory that is removed again after the test. */
function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-provenance-'))
  try {
    run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * A fake session root.
 *
 * The harness groups sessions under a per-project directory and names the
 * session directory after the encoded session id, so that is what is built
 * here.
 */
function fakeSessionRoot(directory, sessions) {
  const root = join(directory, 'sessions')
  for (const [project, ids] of Object.entries(sessions)) {
    const projectDir = join(root, project)
    mkdirSync(projectDir, { recursive: true })
    for (const id of ids) {
      mkdirSync(join(projectDir, encodeSessionSegment(id)), { recursive: true })
    }
  }
  return root
}

test('a conversation that is still on this machine is local', () => {
  withDirectory((directory) => {
    const root = fakeSessionRoot(directory, {
      '--home-watery-app-brain--': ['session-abc'],
    })
    const locator = new SessionLocator({ root })

    assert.equal(locator.has('session-abc'), true)

    const found = locator.locate('session-abc')
    assert.equal(found.exists, true)
    assert.ok(found.path?.startsWith(root), 'the path is inside the session root')
    assert.ok(existsSync(join(root, '--home-watery-app-brain--', 'session-abc')))

    assert.equal(sourceOrigin({ session: 'session-abc' }, locator).state, 'local')
  })
})

test('a conversation that is not on this machine is a dangling pointer', () => {
  withDirectory((directory) => {
    const root = fakeSessionRoot(directory, {
      '--home-watery-app-brain--': ['session-abc'],
    })
    const locator = new SessionLocator({ root })

    assert.equal(locator.has('session-gone'), false)
    assert.deepEqual(locator.locate('session-gone'), { exists: false })
    assert.equal(sourceOrigin({ session: 'session-gone' }, locator).state, 'missing')
  })
})

test('a machine without a session root says nothing about the card', () => {
  withDirectory((directory) => {
    const locator = new SessionLocator({ root: join(directory, 'nowhere') })

    assert.equal(locator.rootExists(), false)
    assert.equal(locator.has('session-abc'), false)
    assert.equal(sourceOrigin({ session: 'session-abc' }, locator).state, 'unknown')
  })
})

test('a card without a session id says nothing about the card', () => {
  withDirectory((directory) => {
    const root = fakeSessionRoot(directory, {
      '--home-watery-app-brain--': ['session-abc'],
    })
    const locator = new SessionLocator({ root })

    assert.equal(sourceOrigin({ session: '' }, locator).state, 'unknown')
    assert.equal(sourceOrigin({ session: '   ' }, locator).state, 'unknown')
    assert.equal(sourceOrigin({}, locator).state, 'unknown')
    assert.equal(sourceOrigin({ session: '' }, locator).state !== 'missing', true)
  })
})

test('a session id with a dot still matches its escaped directory', () => {
  withDirectory((directory) => {
    const root = join(directory, 'sessions')
    // The harness keeps a dot inside a name literal, but a directory that
    // escaped it must still be found: the decoded name is compared too.
    mkdirSync(join(root, '--literal--'), { recursive: true })
    mkdirSync(join(root, '--literal--', 'session.a.b'), { recursive: true })
    mkdirSync(join(root, '--escaped--'), { recursive: true })
    mkdirSync(join(root, '--escaped--', 'session~002Ea~002Eb'), { recursive: true })

    const locator = new SessionLocator({ root })

    assert.equal(locator.has('session.a.b'), true)
    assert.equal(locator.locate('session.a.b').exists, true)
    assert.equal(sourceOrigin({ session: 'session.a.b' }, locator).state, 'local')
  })
})

test('the encoder follows the harness rule, special cases included', () => {
  assert.equal(encodeSessionSegment('.'), '~002E')
  assert.equal(encodeSessionSegment('..'), '~002E~002E')
  assert.throws(() => encodeSessionSegment(''), /empty path segment/)

  assert.equal(encodeSessionSegment('session-abc'), 'session-abc')
  assert.equal(
    encodeSessionSegment('session.a.b'),
    'session.a.b',
    'a dot inside a name stays literal; only a whole segment is escaped',
  )
  assert.equal(encodeSessionSegment('a b'), 'a~0020b')
  assert.equal(encodeSessionSegment('~'), '~007E')
  assert.equal(encodeSessionSegment('a/b'), 'a~002Fb')
})

test('the encoder and its inverse agree on every session id', () => {
  for (const id of ['session-abc', 'session.a.b', '.', '..', 'a b', '~tilde', '会话-1']) {
    assert.equal(decodeSessionSegment(encodeSessionSegment(id)), id)
  }
})

test('the locator lists the conversations it can see', () => {
  withDirectory((directory) => {
    const root = fakeSessionRoot(directory, {
      '--home-watery-app-brain--': ['session-abc', 'session.a.b'],
      '--home-watery-app-dsh--': ['session-xyz'],
    })
    const locator = new SessionLocator({ root })

    assert.deepEqual(locator.list().sort(), ['session-abc', 'session-xyz', 'session.a.b'])
  })
})

test('the locator does not walk out of the session root through a symlink', () => {
  withDirectory((directory) => {
    const outside = join(directory, 'outside')
    mkdirSync(outside, { recursive: true })
    mkdirSync(join(outside, 'session-elsewhere'), { recursive: true })

    const root = join(directory, 'sessions')
    mkdirSync(root, { recursive: true })
    symlinkSync(outside, join(root, '--linked--'))

    const locator = new SessionLocator({ root })
    assert.equal(locator.has('session-elsewhere'), false)
    assert.deepEqual(locator.list(), [])
  })
})

test('the session root follows the same precedence as the harness home', () => {
  assert.equal(resolveSessionRoot({ root: '/tmp/sessions' }), '/tmp/sessions')
  assert.equal(resolveSessionRoot({ home: '/tmp/dsh' }), join('/tmp/dsh', 'sessions'))
  assert.equal(
    resolveSessionRoot({ env: { DSH_HOME: '/tmp/env-home' } }),
    join('/tmp/env-home', 'sessions'),
  )
  assert.equal(
    resolveSessionRoot({ home: '/tmp/dsh', env: { DSH_HOME: '/tmp/env-home' } }),
    join('/tmp/dsh', 'sessions'),
    'an explicit override wins over the environment',
  )
})
