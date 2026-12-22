/**
 * The dream: what a brain does to its own memories while nobody is looking.
 *
 * Two properties matter more than anything else here.
 *
 * The first is that the dream *proposes*. A machine that rewrites its own
 * memory with a model in the loop is a machine that can rewrite your memory
 * with a model in the loop. So the pass may demote a memory out of the
 * projection — which is reversible and loses nothing — but every change to
 * what a memory *says* lands in the approval queue like everything else.
 *
 * The second is that the dream is reproducible. The same memories and the same
 * clock produce the same plan, because the rules are fixed and nothing in the
 * pass calls a model.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  approveProposal,
  buildIndex,
  listCards,
  planDreaming,
  runDreaming,
  validateAmendment,
  writeCard,
} = await import('../lib/index.js')

/** A card in the shape the plugin writes it. */
function aCard(overrides = {}) {
  return {
    id: '2026-06-npm-package-name',
    type: 'decision',
    title: 'The npm package is dsh-agent-brain',
    aliases: ['npm', 'package name'],
    source: { session: 's-2026-06-22', messages: [41, 47], at: '2026-06-22T10:03:00+08:00' },
    verification: 'npm view dsh-agent-brain → 0.1.0',
    rationale: 'It decides where the plugin is published.',
    state: 'warm',
    lastRecalledAt: '',
    body: 'The package was renamed because `dsh-brain` was taken on npm.',
    ...overrides,
  }
}

/** A temporary brain directory with a git history. */
function withBrain(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-dream-'))
  try {
    execFileSync('git', ['init', '-q', directory], { stdio: 'ignore' })
    execFileSync('git', ['-C', directory, 'add', '-A'], { stdio: 'ignore' })
    execFileSync(
      'git',
      [
        '-C',
        directory,
        '-c',
        'user.name=human',
        '-c',
        'user.email=human@example.com',
        'commit',
        '-q',
        '-m',
        'brain: initial state',
        '--allow-empty',
      ],
      { stdio: 'ignore' },
    )
    run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('a memory nobody used for a long time leaves the projection', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({ state: 'hot', lastRecalledAt: '2026-01-01T00:00:00Z' }))
    const plan = planDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    assert.equal(plan.demotions.length, 1)
    assert.equal(plan.demotions[0].cardId, '2026-06-npm-package-name')
    assert.equal(plan.demotions[0].to, 'cold')
    assert.match(plan.demotions[0].reason, /Not recalled for/)
    assert.equal(plan.findings.filter((finding) => finding.kind === 'stale').length, 1)
  })
})

test('a memory that was used lately stays where it is', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({ state: 'hot', lastRecalledAt: '2026-05-30T00:00:00Z' }))
    const plan = planDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    assert.equal(plan.demotions.length, 0)
  })
})

test('the same memories and the same clock produce the same plan', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({ state: 'warm', source: { ...aCard().source, at: '2026-01-01T00:00:00Z' } }))
    const now = new Date('2026-06-01T00:00:00Z')
    const first = planDreaming(root, { now })
    const second = planDreaming(root, { now })
    assert.deepEqual(first.demotions, second.demotions)
    assert.deepEqual(first.amendments, second.amendments)
  })
})

test('a long memory is proposed for compression, not compressed', () => {
  withBrain((root) => {
    const long = 'The body of this memory is much longer than a projection line. '.repeat(20).trim()
    writeCard(root, 'memory', aCard({ body: long }))
    const plan = planDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    const amendment = plan.amendments.find((entry) => entry.kind === 'oversized')
    assert.ok(amendment, 'the pass notices a body that grew too long')
    assert.equal(amendment.target, '2026-06-npm-package-name')
    assert.ok(amendment.patch.body.length < long.length)

    // Proposing is not doing: the body on disk is untouched.
    const card = listCards(root, 'memory')[0]
    assert.equal(card.body, long)
  })
})

test('two memories under the same name are proposed for a merge, newest wins', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({
      id: '2026-01-old-name',
      body: 'The package was called dsh-brain.',
      source: { session: 's-2026-01', messages: [3], at: '2026-01-10T00:00:00Z' },
    }))
    writeCard(root, 'memory', aCard({
      id: '2026-06-new-name',
      body: 'The package is called dsh-agent-brain.',
      source: { session: 's-2026-06', messages: [9], at: '2026-06-10T00:00:00Z' },
    }))
    const plan = planDreaming(root, { now: new Date('2026-07-01T00:00:00Z') })
    const conflict = plan.amendments.find((entry) => entry.kind === 'conflict')
    assert.ok(conflict, 'the pass notices the clash')
    assert.equal(conflict.target, '2026-01-old-name')
    assert.match(conflict.patch.body, /dsh-agent-brain/)
    assert.match(conflict.rationale, /reject to keep both/)
  })
})

test('a memory that cannot be asked for by name is proposed for more aliases', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({ aliases: ['npm'] }))
    const plan = planDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    const amendment = plan.amendments.find((entry) => entry.kind === 'alias-gap')
    assert.ok(amendment, 'the pass notices the gap')
    assert.ok(amendment.patch.aliases.length >= 2)
    assert.ok(amendment.patch.aliases.includes('npm'))
  })
})

test('an amendment changes the card it names, and leaves the rest alone', () => {
  withBrain((root) => {
    const long = 'A long memory that the projection never showed in full. '.repeat(20).trim()
    writeCard(root, 'memory', aCard({ body: long }))
    const plan = planDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    const amendment = plan.amendments.find((entry) => entry.kind === 'oversized')
    assert.ok(amendment, 'the pass proposes a compression')

    // The proposal lands in the queue, not in the memory.
    const proposal = {
      id: amendment.id,
      type: amendment.type,
      title: amendment.title,
      aliases: amendment.aliases,
      source: { session: 's-2026-06-22', messages: [41, 47], at: '2026-06-22T10:03:00+08:00' },
      verification: 'npm view dsh-agent-brain → 0.1.0',
      rationale: amendment.rationale,
      state: 'cold',
      lastRecalledAt: '',
      body: amendment.body,
      patch: amendment.patch,
      patchTarget: amendment.target,
    }
    writeCard(root, 'proposal', proposal)

    const before = listCards(root, 'memory')[0]
    approveProposal(root, amendment.id)
    const after = listCards(root, 'memory')[0]

    assert.equal(after.body, amendment.patch.body)
    assert.equal(after.source.session, before.source.session, 'the source survives an amendment')
    assert.deepEqual(after.source.messages, before.source.messages)
    assert.equal(after.state, before.state, 'the heat of a memory is not amended')
    assert.equal(listCards(root, 'proposal').length, 0, 'the amendment leaves the queue')
  })
})

test('an amendment without a target, or without a change, is refused', () => {
  assert.throws(
    () => validateAmendment({ patch: { body: 'x' } }),
    (error) => error.code === 'card/missing-field' && /patch_target/.test(error.message),
  )
  assert.throws(
    () => validateAmendment({ patch_target: 'a-card', patch: {} }),
    (error) => error.code === 'card/missing-field' && /changes nothing/.test(error.message),
  )
  assert.throws(
    () => validateAmendment({ patch_target: 'a-card', patch: { aliases: ['one'] } }),
    (error) => error.code === 'card/missing-field' && /alias list/.test(error.message),
  )
})

test('a dream demotes what is stale and proposes what it would change', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({
      state: 'hot',
      lastRecalledAt: '2026-01-01T00:00:00Z',
      body: 'A long memory. '.repeat(80).trim(),
    }))
    const result = runDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    assert.equal(result.committed, true)
    assert.deepEqual(result.demoted, ['2026-06-npm-package-name'])
    assert.equal(result.proposed.length, 1)

    const card = listCards(root, 'memory')[0]
    assert.equal(card.state, 'cold', 'the stale memory went cold')
    assert.equal(card.body, 'A long memory. '.repeat(80).trim(), 'and its body is untouched')
    assert.equal(listCards(root, 'proposal').length, 1, 'the change waits in the queue')
  })
})

test('a dream leaves the brain in one commit, and the tree clean', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({ state: 'hot', lastRecalledAt: '2026-01-01T00:00:00Z' }))
    runDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    const log = execFileSync('git', ['-C', root, 'log', '--format=%s|%an', '-n', '2'], {
      encoding: 'utf8',
    })
    assert.match(log, /dream: 1 demotion/)
    assert.match(log, /\|dreaming/)
    const status = execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' })
    assert.equal(status.trim(), '', 'the brain is left clean')
  })
})

test('a brain with nothing to dream about is left alone', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({ state: 'hot', lastRecalledAt: '2026-06-01T00:00:00Z' }))
    const result = runDreaming(root, { now: new Date('2026-06-02T00:00:00Z') })
    assert.equal(result.committed, false)
    assert.match(result.notes[0], /Nothing to dream/)
    const card = listCards(root, 'memory')[0]
    assert.equal(card.state, 'hot')
  })
})

test('the projection the model sees is rebuilt after a dream', () => {
  withBrain((root) => {
    writeCard(root, 'memory', aCard({ state: 'hot', lastRecalledAt: '2026-01-01T00:00:00Z' }))
    runDreaming(root, { now: new Date('2026-06-01T00:00:00Z') })
    const index = buildIndex(root)
    const line = index.split('\n').find((entry) => entry.includes('2026-06-npm-package-name'))
    assert.ok(line, 'the cold memory is still a clue')
    assert.ok(!line.includes('aliases:'), 'but it is only a clue')
  })
})
