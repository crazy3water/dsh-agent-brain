/**
 * The second layer of dreaming: what a model can see that the rules cannot.
 *
 * Nothing in here calls a model or touches the disk. The point of these tests
 * is that the night can be checked without a key: the pairs are chosen by
 * rules, the model's answer is checked by rules, and a proposal that does not
 * pass never becomes an amendment.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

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

/**
 * The cross-checking helpers, built from source.
 *
 * The bundle the host loads only carries the exports the host needs, and the
 * helpers that do the cross-checking are not among them. So the source is
 * built here — the same way `scripts/build.mjs` builds it — and the result is
 * imported.
 */
async function loadConsolidate() {
  const dir = await mkdtemp(join(tmpdir(), 'brain-consolidate-'))
  const outfile = join(dir, 'consolidate.mjs')
  try {
    await build({
      entryPoints: [fileURLToPath(new URL('../src/host/dreaming/consolidate.ts', import.meta.url))],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node22',
      logLevel: 'silent',
    })
    return await import(pathToFileURL(outfile).href)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const { salientTokens, coverageOf, crossCheckProposal } = await loadConsolidate()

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

/**
 * The content of a proposal, checked against the memories it talks about.
 *
 * The rules above only look at the shape of a proposal. These look at what it
 * says: a merge that keeps the substance of one memory and drops the other
 * is not a merge, and a text that names a version nobody ever said is not a
 * memory.
 *
 * A correction is the exception. It is *meant* to name the version the old
 * memory got wrong, so what it has to keep is the topic, not the facts.
 */

/** Two memories that say different things about the same package. */
function pair() {
  const left = card({
    id: 'a',
    title: 'the npm package',
    body: 'the npm package is called dsh-agent-brain',
  })
  const right = card({
    id: 'b',
    title: 'the publish name',
    body: 'the publish name is dsh-agent-brain',
  })
  return { left, right, candidates: [{ left, right, score: 0.8, reason: 'r' }] }
}

/** What the model answered, in the shape it answers in. */
function answer(proposal) {
  return JSON.stringify({ proposals: [proposal] })
}

test('the words that carry a fact are the numbers and the names', () => {
  const tokens = salientTokens('BRAIN.md moved to 2.0 in 2026')
  assert.ok(tokens.includes('2.0'), 'a version is a fact')
  assert.ok(tokens.includes('2026'), 'a year is a fact')
  assert.ok(tokens.includes('brain.md'), 'a file name is a fact')
  assert.ok(tokens.includes('brain'), 'the parts of a file name are facts')
  assert.ok(tokens.includes('md'), 'the parts of a file name are facts')
})

test('a coverage says how much of a card a text still says', () => {
  const terms = salientTokens('the npm package is called dsh-agent-brain')
  assert.equal(coverageOf(terms, 'the npm package is called dsh-agent-brain'), 1)
  assert.ok(coverageOf(terms, 'the npm package') < 0.6, 'a text that says less is covered less')
  assert.equal(coverageOf([], 'anything at all'), 1, 'there was nothing to lose')
})

test('a merge that drops what the left card said is rejected', () => {
  const { candidates } = pair()
  const result = parseConsolidationReply(
    answer({
      kind: 'merge',
      target: 'a',
      other: 'b',
      title: 'the publish name',
      body: 'the publish name is dsh-agent-brain',
      rationale: 'they say the same thing',
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 0, 'the proposal is not kept')
  assert.equal(result.rejected.length, 1)
  assert.ok(result.rejected[0].includes('drops what the left card said'), result.rejected[0])
})

test('a merge that keeps what both cards said is kept', () => {
  const left = card({
    id: 'a',
    title: 'the npm package',
    body: 'the npm package is called dsh-agent-brain and it lives on the npm registry',
  })
  const right = card({
    id: 'b',
    title: 'the publish name',
    body: 'the publish name is dsh-agent-brain and the version is 0.1.0',
  })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    answer({
      kind: 'merge',
      target: 'a',
      other: 'b',
      title: 'the npm package and the publish name',
      body:
        'the npm package is called dsh-agent-brain and it lives on the npm registry; ' +
        'the publish name is dsh-agent-brain and the version is 0.1.0',
      rationale: 'they say the same thing',
    }),
    candidates,
  )
  assert.equal(result.rejected.length, 0, result.rejected.join('; '))
  assert.equal(result.proposals.length, 1)
  assert.equal(result.proposals[0].kind, 'merge')
})

test('a merge that states a fact neither card mentions is rejected', () => {
  const { candidates } = pair()
  const result = parseConsolidationReply(
    answer({
      kind: 'merge',
      target: 'a',
      other: 'b',
      title: 'the npm package',
      body: 'the npm package is called dsh-agent-brain and the version is 2.0',
      rationale: 'they say the same thing',
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 0, 'the proposal is not kept')
  assert.ok(result.rejected[0].includes('states a fact neither card mentions: 2.0'), result.rejected[0])
})

test('a short sentence is not measured for coverage', () => {
  const left = card({ id: 'a', title: 'tea', body: 'we drink tea' })
  const right = card({ id: 'b', title: 'coffee', body: 'we drink coffee' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    answer({
      kind: 'merge',
      target: 'a',
      other: 'b',
      title: 'tea',
      body: 'we drink tea',
      rationale: 'they are both drinks',
    }),
    candidates,
  )
  assert.equal(result.rejected.length, 0, result.rejected.join('; '))
  assert.equal(result.proposals.length, 1, 'a short sentence is not a lost fact')
})

test('an expand that drops what the target card said is rejected', () => {
  const { left, candidates } = pair()
  const result = parseConsolidationReply(
    answer({
      kind: 'expand',
      target: 'a',
      title: 'the npm package',
      body: 'the npm package is nice',
      rationale: 'it says more',
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 0, 'the proposal is not kept')
  assert.ok(result.rejected[0].includes('drops what the target card said'), result.rejected[0])
  assert.ok(left.id === 'a', 'the memory itself is untouched')
})

test('a supersede that is about a different thing is rejected', () => {
  const left = card({
    id: 'a',
    title: 'the npm registry',
    body: 'the npm registry is npmjs and the version is 0.1.0 and the scope is public',
  })
  const right = card({ id: 'b', title: 'the registry', body: 'the registry moved to npmjs' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    answer({
      kind: 'supersede',
      target: 'a',
      other: 'b',
      title: 'the tea recipe',
      body: 'the tea recipe uses water that is not too hot',
      rationale: 'the newer memory replaces the older one',
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 0, 'the proposal is not kept')
  assert.equal(result.rejected.length, 1)
  assert.ok(result.rejected[0].includes('not about the same thing'), result.rejected[0])
})

test('a supersede that corrects the version number is kept', () => {
  const left = card({
    id: 'a',
    title: 'the node version',
    body: 'we run on Node 22',
  })
  const right = card({ id: 'b', title: 'the node version', body: 'we run on Node 24' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    answer({
      kind: 'supersede',
      target: 'a',
      other: 'b',
      title: 'the node version',
      body: 'we run on Node 24',
      rationale: 'the newer memory says a different version',
    }),
    candidates,
  )
  assert.equal(result.rejected.length, 0, result.rejected.join('; '))
  assert.equal(result.proposals.length, 1, 'a correction is what a supersede is for')
})

test('a supersede that changes the number does not trip the invented-fact check', () => {
  const left = card({
    id: 'a',
    title: 'the npm registry',
    body: 'the npm registry is npmjs and the scope is public',
  })
  const right = card({ id: 'b', title: 'the npm registry', body: 'the npm registry is npmjs' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    answer({
      kind: 'supersede',
      target: 'a',
      other: 'b',
      title: 'the npm registry',
      body: 'the npm registry is npmjs and the version is 2.0',
      rationale: 'the newer memory says which version is published',
    }),
    candidates,
  )
  assert.equal(result.rejected.length, 0, result.rejected.join('; '))
  assert.equal(result.proposals.length, 1, 'a correction may name a version the card never said')
})

test('a supersede that drops the topic entirely is rejected', () => {
  const left = card({
    id: 'a',
    title: 'the staging server',
    body: 'the staging server runs on port 8080',
  })
  const right = card({ id: 'b', title: 'the server', body: 'the server moved to a new host' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    answer({
      kind: 'supersede',
      target: 'a',
      other: 'b',
      title: 'the office plants',
      body: 'the office plants need watering on fridays',
      rationale: 'the newer memory replaces the older one',
    }),
    candidates,
  )
  assert.equal(result.proposals.length, 0, 'the proposal is not kept')
  assert.equal(result.rejected.length, 1)
  assert.ok(result.rejected[0].includes('not about the same thing'), result.rejected[0])
})

test('the cross-check names the card whose facts were lost', () => {
  const { candidates } = pair()
  const reason = crossCheckProposal(
    {
      kind: 'merge',
      target: 'a',
      other: 'b',
      title: 'the publish name',
      body: 'the publish name is dsh-agent-brain',
      rationale: 'they say the same thing',
    },
    candidates,
  )
  assert.ok(reason?.includes('left card'), reason)
})

test('a text that says the same thing in other words is kept', () => {
  const left = card({
    id: 'a',
    title: 'the npm package',
    body: 'the npm package is called dsh-agent-brain',
  })
  const right = card({ id: 'b', title: 'the publish name', body: 'the publish name is dsh-agent-brain' })
  const candidates = [{ left, right, score: 0.8, reason: 'r' }]
  const result = parseConsolidationReply(
    answer({
      kind: 'supersede',
      target: 'a',
      other: 'b',
      title: 'the npm package',
      body: 'the npm package is called dsh-agent-brain, and it is published under that name',
      rationale: 'the newer memory says it better',
    }),
    candidates,
  )
  assert.equal(result.rejected.length, 0, result.rejected.join('; '))
  assert.equal(result.proposals.length, 1, 'saying it in other words is not losing it')
})

