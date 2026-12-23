/**
 * The brain file that changes under a running session.
 *
 * Two promises are tested here, and they pull in opposite directions:
 *
 * - the system prompt stays byte-identical, so the provider's cache of the
 *   prompt prefix survives;
 * - the model still learns that its human owner rewrote the brain.
 *
 * The first is a promise about the head, the second about the tail.
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BRAIN_FILE_NAME,
  LiveBrain,
  buildBrainUpdateBlock,
} = await import('../lib/index.js')

/** A brain directory with a file in it. */
function withBrainFile(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-live-'))
  const root = join(directory, 'brain')
  const file = join(root, BRAIN_FILE_NAME)
  mkdirSync(root, { recursive: true })
  writeFileSync(file, '# Editor\n\nBe brief.\n', 'utf8')
  try {
    run({ root, file, directory })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** A live brain over a directory, with the change log it writes into. */
function liveBrain(root, options = {}) {
  const changes = []
  const brain = new LiveBrain({
    root,
    brain: { id: 'editor-abc123', name: 'Editor' },
    frozenContent: '# Editor\n\nBe brief.\n',
    frozenText: 'FROZEN',
    onChange: change => changes.push(change),
    ...options,
  })
  return { brain, changes }
}

test('an unchanged file keeps the text the session started with', () => {
  withBrainFile(({ root }) => {
    const { brain, changes } = liveBrain(root)

    assert.equal(brain.text(), 'FROZEN')
    assert.equal(brain.changed, false)
    assert.deepEqual(changes, [], 'nothing changed, so nothing is announced')
  })
})

test('a changed file is announced with the new content', () => {
  withBrainFile(({ root, file }) => {
    const { brain, changes } = liveBrain(root)

    writeFileSync(file, '# Editor\n\nBe exhaustive.\n', 'utf8')
    const text = brain.text()

    assert.match(text, /<brain-update>/)
    assert.match(text, /Be exhaustive\./)
    assert.match(text, /brain id: editor-abc123/)
    assert.match(text, /replaces the brain text that was injected/, 'the update says what it replaces')
    assert.doesNotMatch(text, /FROZEN/, 'the frozen text is replaced, not appended to')
    assert.equal(brain.changed, true)
    assert.equal(changes.length, 1)
    assert.equal(changes[0].state, 'changed')
  })
})

test('a change is announced once, not once per turn', () => {
  withBrainFile(({ root, file }) => {
    const { brain, changes } = liveBrain(root)

    writeFileSync(file, '# Editor\n\nBe exhaustive.\n', 'utf8')
    brain.text()
    brain.text()
    brain.text()

    assert.equal(changes.length, 1, 'the same file is one change')
  })
})

test('a file that comes back is not a change', () => {
  withBrainFile(({ root, file }) => {
    const { brain, changes } = liveBrain(root)

    writeFileSync(file, '# Editor\n\nBe exhaustive.\n', 'utf8')
    brain.text()
    writeFileSync(file, '# Editor\n\nBe brief.\n', 'utf8')

    assert.equal(brain.text(), 'FROZEN', 'the file is what the session started with again')
    assert.equal(changes.length, 1)
    assert.equal(brain.changed, false)
  })
})

test('an emptied file says so instead of pretending it is content', () => {
  withBrainFile(({ root, file }) => {
    const { brain, changes } = liveBrain(root)

    writeFileSync(file, '', 'utf8')
    const text = brain.text()

    assert.match(text, /The file is empty now\./)
    assert.doesNotMatch(text, /--- BEGIN BRAIN ---/, 'there is no content to wrap')
    assert.equal(changes[0].state, 'emptied')
  })
})

test('a missing file says so instead of pretending it is content', () => {
  withBrainFile(({ root, file }) => {
    const { brain, changes } = liveBrain(root)

    unlinkSync(file)
    const text = brain.text()

    assert.match(text, /The file is gone now\./)
    assert.doesNotMatch(text, /--- BEGIN BRAIN ---/)
    assert.equal(changes[0].state, 'missing')
  })
})

test('a file that cannot be read is not mistaken for a file that is gone', () => {
  // Permissions do not apply to root, and the test would be meaningless
  // there — so it says so and moves on rather than pretending.
  if (typeof process.getuid === 'function' && process.getuid() === 0) return

  withBrainFile(({ root, file }) => {
    const { brain, changes } = liveBrain(root)

    chmodSync(file, 0o000)
    try {
      const text = brain.text()

      assert.match(text, /The file cannot be read now\./)
      assert.doesNotMatch(text, /The file is gone now\./)
      assert.equal(changes[0].state, 'unreadable')
    } finally {
      chmodSync(file, 0o600)
    }
  })
})

test('the update block never loses the brain marker', () => {
  const block = buildBrainUpdateBlock({
    id: 'editor-abc123',
    name: 'Editor',
    content: 'Be brief.\n',
    path: '/tmp/brain/BRAIN.md',
    changedAt: 1_700_000_000_000,
    state: 'changed',
  })

  assert.match(block, /brain id: editor-abc123/)
  assert.match(block, /\/tmp\/brain\/BRAIN\.md/)
  assert.match(block, /--- BEGIN BRAIN ---/)
  assert.match(block, /--- END BRAIN ---/)
})

test('the tail never goes empty, so the channel is never lost', () => {
  withBrainFile(({ root, file }) => {
    const { brain } = liveBrain(root)

    assert.ok(brain.text().length > 0)
    writeFileSync(file, '# Editor\n\nSomething else.\n', 'utf8')
    assert.ok(brain.text().length > 0)
    unlinkSync(file)
    assert.ok(brain.text().length > 0)
  })
})
