/**
 * The second layer of dreaming: what a model can see that the rules cannot.
 *
 * Nothing in here calls a model or touches the disk. The point of these tests
 * is that the night can be checked without a key: the pairs are chosen by
 * rules, the model's answer is checked by rules, and a proposal that does not
 * pass never becomes an amendment.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const {
  DEFAULT_MAX_PAIRS,
  DEFAULT_MIN_SCORE,
  buildConsolidationPrompt,
  consolidationAmendments,
  parseConsolidationReply,
  scorePair,
  selectConsolidationCandidates,
  tokenize,
} = await import('../lib/index.js')

/** One memory card, with only the fields the second layer looks at. */
function card(overrides = {}) {
  return {
    id: 'card-1',
    type: 'decision',
    title: 'the package name',
    aliases: [],
    source: { session: 'session-1', messages: [1], at: '2026-12-01T00:00:00.000Z' },
    verification: '',
    rationale: '',
    state: 'warm',
    lastRecalledAt: '',
    body: 'the npm package is called dsh-agent-brain',
    ...overrides,
  }
}

test('a text is broken into the pieces two memories are compared by', () => {
  const tokens = tokenize('The npm package is called dsh-agent-brain')
  assert.ok(tokens.includes('npm'), 'the words are kept')
  assert.ok(tokens.includes('dsh-agent-brain'), 'a name with dashes is one word')
  assert.ok(!tokens.includes('the'), 'the words that say nothing are dropped')
})

test('a chinese text is compared by the pairs of characters that overlap', () => {
  const tokens = tokenize('包名改成了 dsh-agent-brain')
  assert.ok(tokens.includes('包名'), 'the first pair is kept')
  assert.ok(tokens.includes('名改'), 'the pairs overlap')
  assert.ok(!tokenize('因为所以').includes('因为'), 'the pairs that say nothing are dropped')
})

test('a decision and a lesson are never a pair', () => {
  const left = card({ id: 'a', type: 'decision', body: 'the package name is dsh-agent-brain' })
  const right = card({ id: 'b', type: 'lesson', body: 'the package name is dsh-agent-brain' })
  assert.equal(scorePair(left, right), undefined)
})

test('two memories with the same name are left to the deterministic pass', () => {
  const left = card({ id: 'a', title: 'the package name' })
  const right = card({ id: 'b', title: 'The Package Name' })
  assert.equal(scorePair(left, right), undefined)
})

test('two memories that talk about the same thing are paired', () => {
  const left = card({
    id: 'a',
    title: 'the npm package is called dsh-agent-brain',
    body: 'we publish under the name dsh-agent-brain',
  })
  const right = card({
    id: 'b',
    title: 'the name we publish under was changed to dsh-agent-brain',
    body: 'the publish name is dsh-agent-brain now',
  })
  const candidate = scorePair(left, right)
  assert.ok(candidate, 'the pair is found')
  assert.ok(candidate.score >= DEFAULT_MIN_SCORE, `the pair is alike enough (${candidate.score})`)
  assert.ok(candidate.reason.includes('they talk about'), 'the reason says why')
})

test('a shared alias makes a pair more alike', () => {
  const left = card({ id: 'a', title: 'alpha thing', body: 'alpha beta gamma', aliases: [] })
  const stranger = card({ id: 'b', title: 'beta thing', body: 'alpha beta delta', aliases: [] })
  const without = scorePair(left, stranger)
  assert.ok(without, 'the pair is found')

  // The same two memories, but both can be asked for by the same name.
  const namesake = card({
    id: 'b',
    title: 'beta thing',
    body: 'alpha beta delta',
    aliases: ['alpha-thing'],
  })
  const with_ = scorePair(card({ ...left, aliases: ['alpha-thing'] }), namesake)
  assert.ok(with_, 'the pair is found')
  assert.ok(with_.score > without.score, `the shared alias adds (${with_.score} vs ${without.score})`)
  assert.ok(with_.reason.includes('both can be asked for as'), 'the reason says why')
})

test('only the best pairs are shown to the model', () => {
  const cards = [
    card({ id: 'a', title: 'alpha thing', body: 'alpha beta gamma' }),
    card({ id: 'b', title: 'beta thing', body: 'alpha beta gamma' }),
    card({ id: 'c', title: 'gamma thing', body: 'alpha beta gamma' }),
    card({ id: 'd', title: 'delta thing', body: 'alpha beta gamma' }),
  ]
  const pairs = selectConsolidationCandidates(cards, { maxPairs: 2 })
  assert.equal(pairs.length, 2, 'the model is not shown more than it can read')
  for (let index = 1; index < pairs.length; index += 1) {
    assert.ok(pairs[index - 1].score >= pairs[index].score, 'the pairs come in order of likeness')
  }
  assert.equal(DEFAULT_MAX_PAIRS, 8)
})

test('a lonely memory is never paired', () => {
  const cards = [
    card({ id: 'a', title: 'the npm package', body: 'dsh-agent-brain is the npm package name' }),
    card({ id: 'b', title: 'the tea recipe', body: 'use water that is not too hot' }),
  ]
  assert.equal(selectConsolidationCandidates(cards).length, 0)
})

test('the model is shown both memories of every pair', () => {
  const left = card({ id: 'a', title: 'the npm package is called dsh-agent-brain' })
  const right = card({ id: 'b', title: 'the publish name changed to dsh-agent-brain' })
  const prompt = buildConsolidationPrompt([
    { left, right, score: 0.8, reason: 'they talk about the same words' },
  ])
  assert.ok(prompt.system.includes('You may only propose'), 'the model is told it may only propose')
  assert.ok(prompt.user.includes('id: a'), 'the first memory is shown')
  assert.ok(prompt.user.includes('id: b'), 'the second memory is shown')
  assert.ok(prompt.user.includes('they talk about the same words'), 'the reason is shown')
})

test('an answer in a code fence is read', () => {
  const candidates = []
  const result = parseConsolidationReply(
    '```json\n{"proposals":[]}\n```',
    candidates,
  )
  assert.equal(result.proposals.length, 0)
  assert.equal(result.rejected.length, 0, 'a clean answer has nothing to report')
})

test('an answer that is not JSON at all is reported, not thrown', () => {
  const result = parseConsolidationReply('I think they are the same thing.', [])
  assert.equal(result.proposals.length, 0)
  assert.equal(result.rejected.length, 1)
  assert.ok(result.rejected[0].includes('not JSON'))
})

test('a proposal about a memory that was not on the table is dropped', () => {
  const left = card({ id: 'a' })
  const right = card({ id: 'b' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    JSON.stringify({
      proposals: [
        {
          kind: 'merge',
          target: 'c',
          other: 'd',
          title: 'a title',
          body: 'a body',
          rationale: 'because',
        },
      ],
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 0)
  assert.ok(result.rejected[0].includes('not one of the memories on the table'))
})

test('a proposal of an unknown kind is dropped', () => {
  const left = card({ id: 'a' })
  const right = card({ id: 'b' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    JSON.stringify({
      proposals: [
        { kind: 'delete', target: 'a', title: 't', body: 'b', rationale: 'r' },
      ],
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 0)
  assert.ok(result.rejected[0].includes('kind'))
})

test('a proposal without a reason is dropped', () => {
  const left = card({ id: 'a' })
  const right = card({ id: 'b' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    JSON.stringify({ proposals: [{ kind: 'merge', target: 'a', title: 't', body: 'b' }] }),
    candidates,
  )
  assert.equal(result.proposals.length, 0)
  assert.ok(result.rejected[0].includes('did not say why'))
})

test('a sound proposal is kept', () => {
  const left = card({ id: 'a', title: 'the npm package' })
  const right = card({ id: 'b', title: 'the publish name' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    JSON.stringify({
      proposals: [
        {
          kind: 'merge',
          target: 'a',
          other: 'b',
          title: 'the publish name is dsh-agent-brain',
          body: 'the npm package is called dsh-agent-brain',
          aliases: ['publish-name'],
          verification: 'look at package.json',
          rationale: 'they say the same thing in different words',
        },
      ],
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 1)
  assert.equal(result.proposals[0].kind, 'merge')
  assert.equal(result.proposals[0].target, 'a')
  assert.deepEqual(result.proposals[0].aliases, ['publish-name'])
})

test('a proposal becomes an amendment that waits for a human', () => {
  const left = card({ id: 'a', title: 'the npm package', aliases: ['package'] })
  const right = card({ id: 'b', title: 'the publish name', aliases: ['publish-name'] })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    JSON.stringify({
      proposals: [
        {
          kind: 'merge',
          target: 'a',
          other: 'b',
          title: 'the publish name is dsh-agent-brain',
          body: 'the npm package is called dsh-agent-brain',
          rationale: 'same thing',
        },
      ],
    }),
    candidates,
  )
  const amendments = consolidationAmendments(result, candidates, new Date(2026, 11, 1))
  assert.equal(amendments.length, 1)
  const amendment = amendments[0]
  assert.equal(amendment.target, 'a')
  assert.equal(amendment.kind, 'merge')
  assert.equal(amendment.patch.body, 'the npm package is called dsh-agent-brain')
  assert.ok(amendment.patch.aliases.includes('package'), 'the own aliases are kept')
  assert.ok(amendment.patch.aliases.includes('publish-name'), 'the other aliases are kept')
  assert.ok(amendment.rationale.includes('The dreaming model read'), 'the note says who asked')
})

test('two proposals about the same memory do not share an id', () => {
  const left = card({ id: 'a' })
  const right = card({ id: 'b' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = {
    proposals: [
      { kind: 'merge', target: 'a', other: 'b', title: 'one', body: 'one', rationale: 'r' },
      { kind: 'expand', target: 'a', other: 'b', title: 'two', body: 'two', rationale: 'r' },
    ],
    rejected: [],
  }
  const amendments = consolidationAmendments(result, candidates, new Date(2026, 11, 1))
  assert.equal(amendments.length, 2)
  assert.notEqual(amendments[0].id, amendments[1].id)
})
