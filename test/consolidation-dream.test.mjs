/**
 * The dream, when a model is asked to take part.
 *
 * The rules dream alone; the model only adds what the rules cannot see. These
 * tests pin the three things that matter when the model is in the room: its
 * proposals wait like everybody else's, its failure does not stop the dream,
 * and the audit says how many proposals came from the model.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BrainLibrary,
  BrainStore,
  openDatabase,
  writeCard,
} = await import('../lib/index.js')

/** A card in the shape the plugin writes it. */
function aCard(overrides = {}) {
  return {
    id: '2026-06-package-name',
    type: 'decision',
    title: 'The npm package is dsh-agent-brain',
    aliases: ['npm'],
    source: { session: 's-1', messages: [1], at: '2026-06-22T10:03:00+08:00' },
    verification: '',
    rationale: '',
    state: 'warm',
    lastRecalledAt: '',
    body: 'The package was renamed because `dsh-brain` was taken on npm.',
    ...overrides,
  }
}

/** A library with a brain, and the consolidator it was given. */
async function withBrain(run, consolidate) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-consolidate-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, {
    root: join(directory, 'brains'),
    ...(consolidate ? { consolidate } : {}),
  })
  const brain = library.createBrain({ name: 'Editor', description: 'drafts' })
  writeCard(store.getBrain(brain.id).root, 'memory', aCard())
  try {
    await run({ library, brain, store })
  } finally {
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

test('the proposals of the model wait like everybody else', async () => {
  const asked = []
  await withBrain(async ({ library, brain, store }) => {
    const result = await library.dream(brain.id)
    const fromTheModel = result.amendments.filter((entry) => /dreaming model/.test(entry.rationale))
    assert.equal(fromTheModel.length, 1, 'the proposal of the model is in the plan')
    assert.equal(fromTheModel[0].target, '2026-06-package-name')
    assert.equal(fromTheModel[0].kind, 'merge')

    // The card itself is untouched: the model proposes, the human decides.
    const audit = store.listAudit({ brainId: brain.id }).filter((entry) => entry.kind === 'memory.dreamed')
    assert.equal(audit.length, 1)
    const detail = JSON.parse(audit[0].detail)
    assert.equal(detail.modelProposals, 1)
  }, async (cards) => {
    asked.push(cards)
    return {
      amendments: [
        {
          id: '2026-12-amend-package-name-merge',
          target: '2026-06-package-name',
          kind: 'merge',
          patch: { body: 'The npm package is called dsh-agent-brain.' },
          type: 'decision',
          title: 'The npm package is dsh-agent-brain',
          aliases: ['npm'],
          body: 'The npm package is called dsh-agent-brain.',
          rationale: 'The dreaming model read it and proposed a merge: same thing.',
        },
      ],
      notes: ['The model was asked about 1 pair(s) of memories and proposed 1.'],
    }
  })
  assert.equal(asked.length, 1, 'the model was asked once')
  assert.equal(asked[0].length, 1, 'the model was shown the memories of the brain')
})

test('a model that cannot be asked does not stop the dream', async () => {
  await withBrain(async ({ library, brain }) => {
    const result = await library.dream(brain.id)
    assert.ok(Array.isArray(result.amendments), 'the dream still happened')
    assert.ok(
      result.notes.some((note) => /the model could not be asked/i.test(note)),
      `the note says what happened: ${result.notes.join(' | ')}`,
    )
  }, async () => {
    throw new Error('the key is wrong')
  })
})

test('a brain without a model dreams the same way it always did', async () => {
  await withBrain(async ({ library, brain, store }) => {
    const result = await library.dream(brain.id)
    assert.equal(
      result.amendments.filter((entry) => /dreaming model/.test(entry.rationale)).length,
      0,
      'no proposal came from a model',
    )
    const audit = store.listAudit({ brainId: brain.id }).filter((entry) => entry.kind === 'memory.dreamed')
    assert.equal(JSON.parse(audit[0].detail).modelProposals, 0)
  })
})
