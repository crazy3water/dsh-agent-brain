/**
 * The hippocampus: what a memory card is, and how it moves from a proposal
 * to an approved memory.
 *
 * The contract is deliberately strict — every field of a proposal is
 * required — because a memory that cannot be found, cannot be checked or
 * cannot be walked back to is a memory the system will lie about.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  approveProposal,
  buildIndex,
  cardSummary,
  listCards,
  makeCardId,
  parseCard,
  rejectProposal,
  serializeCard,
  validateProposal,
  validateSource,
  writeCard,
} = await import('../lib/index.js')

/**
 * A proposal as the model submits it: everything but the source, which the
 * host writes.
 */
function completeProposal(overrides = {}) {
  return {
    type: 'decision',
    title: 'The npm package is dsh-agent-brain',
    aliases: ['npm', 'package name'],
    body: 'The package was renamed because `dsh-brain` was taken on npm.',
    verification: 'npm view dsh-agent-brain → 0.1.0',
    rationale: 'It decides where the plugin is published.',
    ...overrides,
  }
}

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

/** A temporary brain directory. */
function withDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-cards-'))
  try {
    run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('a card survives the round trip through its file', () => {
  const card = aCard()
  const parsed = parseCard(serializeCard(card))
  assert.equal(parsed.id, card.id)
  assert.equal(parsed.type, 'decision')
  assert.deepEqual(parsed.aliases, ['npm', 'package name'])
  assert.equal(parsed.source.session, 's-2026-06-22')
  assert.deepEqual(parsed.source.messages, [41, 47])
  assert.equal(parsed.verification, card.verification)
  assert.equal(parsed.body, card.body)
})

test('a card written by a human in a slightly different shape is still read', () => {
  const text = `---
id: 2026-07-hand-written
type: lesson
title: "Do not edit the brain from the model"
aliases:
  - guard
  - "write tool"
source:
  session: s-2026-07-01
  messages: [3]
  at: 2026-07-01T09:00:00+08:00
verification: 'git log --oneline'
state: cold
---

The guard refuses the write and tells the model to hand it over.
`
  const card = parseCard(text)
  assert.equal(card.type, 'lesson')
  assert.deepEqual(card.aliases, ['guard', 'write tool'])
  assert.equal(card.source.at, '2026-07-01T09:00:00+08:00')
  assert.equal(card.state, 'cold')
  assert.match(card.body, /The guard refuses the write/)
})

test('a proposal with a missing field is refused, and the field is named', () => {
  for (const field of ['type', 'title', 'aliases', 'body', 'verification', 'rationale']) {
    const proposal = completeProposal()
    delete proposal[field]
    assert.throws(
      () => validateProposal(proposal),
      (error) => error.code === 'card/missing-field' && /required/.test(error.message),
      `the missing field "${field}" should be refused`,
    )
  }
})

test('a memory without a source cannot be walked back to', () => {
  assert.throws(
    () => validateSource({ messages: [1] }),
    (error) => error.code === 'card/missing-field' && /source\.session/.test(error.message),
  )
  assert.throws(
    () => validateSource({ session: 's', messages: [] }),
    (error) => error.code === 'card/missing-field' && /source\.messages/.test(error.message),
  )
  assert.throws(
    () => validateSource({ session: 's', messages: [1] }),
    (error) => error.code === 'card/missing-field' && /source\.at/.test(error.message),
  )
})

test('a proposal with one alias is refused: one way to ask is not a way to find', () => {
  assert.throws(
    () => validateProposal(completeProposal({ aliases: ['npm'] })),
    (error) => error.code === 'card/missing-field' && /aliases/.test(error.message),
  )
})

test('a complete proposal passes the contract', () => {
  const proposal = validateProposal(completeProposal())
  assert.equal(proposal.type, 'decision')
  assert.equal(proposal.aliases.length, 2)
  // The source is not the model's to write.
  assert.equal('source' in proposal, false)
  assert.deepEqual(validateSource({ session: 's', messages: [41, 47], at: 'now' }).messages, [41, 47])
})

test('an unknown card type is refused', () => {
  assert.throws(
    () => validateProposal(completeProposal({ type: 'gossip' })),
    (error) => error.code === 'card/bad-type',
  )
})

test('a card id reads like a label', () => {
  const id = makeCardId('The npm package is dsh-agent-brain', new Date('2026-06-22T10:03:00+08:00'))
  assert.equal(id, '2026-06-the-npm-package-is-dsh-agent-brain')
})

test('a proposal is not a memory until a human approves it', () => {
  withDirectory((root) => {
    writeCard(root, 'proposal', aCard({ state: 'warm' }))
    assert.equal(listCards(root, 'proposal').length, 1)
    assert.equal(listCards(root, 'memory').length, 0)

    approveProposal(root, '2026-06-npm-package-name')

    assert.equal(listCards(root, 'proposal').length, 0)
    assert.equal(listCards(root, 'memory').length, 1)
  })
})

test('approving rebuilds the projection', () => {
  withDirectory((root) => {
    writeCard(root, 'memory', aCard({ state: 'hot' }))
    const index = buildIndex(root)
    assert.match(index, /The npm package is dsh-agent-brain/)
    assert.match(index, /aliases: npm, package name/)
    assert.match(index, /2026-06-npm-package-name/)
    assert.equal(readFileSync(join(root, 'INDEX.md'), 'utf8'), index)
  })
})

test('the projection keeps less of a card the colder the card is', () => {
  withDirectory((root) => {
    writeCard(root, 'memory', aCard({ id: 'hot-one', state: 'hot' }))
    writeCard(root, 'memory', aCard({ id: 'warm-one', state: 'warm' }))
    writeCard(root, 'memory', aCard({ id: 'cold-one', state: 'cold' }))
    const index = buildIndex(root)
    const hot = index.split('\n').find((line) => line.includes('hot-one')) ?? ''
    const warm = index.split('\n').find((line) => line.includes('warm-one')) ?? ''
    const cold = index.split('\n').find((line) => line.includes('cold-one')) ?? ''
    assert.ok(hot.length > warm.length, 'the hot line carries more than the warm one')
    assert.ok(warm.length > cold.length, 'the warm line carries more than the cold one')
    assert.ok(!cold.includes('aliases:'), 'the cold line is a bare clue')
  })
})

test('a rejected proposal stays as history, with the reason attached', () => {
  withDirectory((root) => {
    writeCard(root, 'proposal', aCard())
    rejectProposal(root, '2026-06-npm-package-name', 'This is a one-off, not a rule.')
    const proposals = listCards(root, 'proposal')
    assert.equal(proposals.length, 1)
    assert.match(proposals[0].rationale, /Rejected: This is a one-off/)
    assert.equal(listCards(root, 'memory').length, 0)
  })
})

test('a card that cannot be parsed does not take the brain with it', () => {
  withDirectory((root) => {
    writeCard(root, 'memory', aCard({ id: 'good-one' }))
    const broken = join(root, 'memory', 'broken-one.md')
    rmSync(broken, { force: true })
    writeFileSync(broken, 'not a card at all', 'utf8')
    assert.deepEqual(
      listCards(root, 'memory').map((card) => card.id),
      ['good-one'],
    )
  })
})

test('a summary is one sentence', () => {
  assert.equal(cardSummary('The package was renamed. Because npm took the name.'), 'The package was renamed.')
})
