/**
 * Asking a model one question, without opening a session.
 *
 * The dream of a brain must not put a 3 a.m. brainstorm in the user's session
 * list, so the call goes through the harness's model service. These tests use
 * a stand-in for that service: they check what the plugin sends, what it reads
 * back, and that a broken answer becomes a broken dream rather than a silent
 * one.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { DEFAULT_DREAM_MAX_TOKENS, askDreamModel } = await import('../lib/index.js')

/** A model service that answers with the chunks it is given. */
function fakeLlm(chunks, providers = [{ id: 'test-provider' }]) {
  const calls = []
  return {
    calls,
    listProviders: () => providers,
    stream(options) {
      calls.push(options)
      return (async function* () {
        for (const chunk of chunks) yield chunk
      })()
    },
  }
}

/** A host context with a model service in it. */
function fakeContext(llm) {
  return { llm }
}

test('the model is asked one question, and the answer is read', async () => {
  const llm = fakeLlm([
    { type: 'text-delta', index: 0, text: '{"proposals":' },
    { type: 'text-delta', index: 0, text: '[]}' },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  const answer = await askDreamModel(
    fakeContext(llm),
    { model: 'test-model' },
    { system: 'the system instruction', user: 'the question' },
  )
  assert.equal(answer.text, '{"proposals":[]}')
  assert.equal(answer.provider, 'test-provider', 'the first route is used when none is named')
  assert.equal(answer.model, 'test-model')

  const call = llm.calls[0]
  assert.equal(call.provider, 'test-provider')
  assert.equal(call.model, 'test-model')
  assert.equal(call.system, 'the system instruction')
  assert.equal(call.messages.length, 1)
  assert.equal(call.messages[0].role, 'user')
  assert.equal(call.messages[0].content[0].text, 'the question')
  assert.equal(call.temperature, 0, 'a dream is not a conversation')
  assert.equal(call.maxTokens, DEFAULT_DREAM_MAX_TOKENS)
})

test('a named route is used', async () => {
  const llm = fakeLlm([{ type: 'text-delta', index: 0, text: 'ok' }], [
    { id: 'first' },
    { id: 'second' },
  ])
  const answer = await askDreamModel(
    fakeContext(llm),
    { model: 'test-model', provider: 'second' },
    { system: 's', user: 'u' },
  )
  assert.equal(answer.provider, 'second')
  assert.equal(llm.calls[0].provider, 'second')
})

test('an adapter that does not stream still answers', async () => {
  const llm = fakeLlm([
    { type: 'block-end', index: 0, block: { type: 'text', text: 'the whole answer' } },
  ])
  const answer = await askDreamModel(fakeContext(llm), { model: 'test-model' }, { system: 's', user: 'u' })
  assert.equal(answer.text, 'the whole answer')
})

test('a failed call is a failed dream, with the reason', async () => {
  const llm = fakeLlm([
    { type: 'finish', reason: { kind: 'error', failure: { message: 'the key is wrong' } } },
  ])
  await assert.rejects(
    () => askDreamModel(fakeContext(llm), { model: 'test-model' }, { system: 's', user: 'u' }),
    /the model call failed: the key is wrong/,
  )
})

test('an empty answer is not an answer', async () => {
  const llm = fakeLlm([{ type: 'finish', reason: { kind: 'stop' } }])
  await assert.rejects(
    () => askDreamModel(fakeContext(llm), { model: 'test-model' }, { system: 's', user: 'u' }),
    /answered with nothing/,
  )
})

test('a brain without a model service cannot dream with a model', async () => {
  await assert.rejects(
    () => askDreamModel({}, { model: 'test-model' }, { system: 's', user: 'u' }),
    /no model service/,
  )
})

test('a brain without a route cannot dream with a model', async () => {
  await assert.rejects(
    () => askDreamModel(fakeContext(fakeLlm([], [])), { model: 'test-model' }, { system: 's', user: 'u' }),
    /no model provider is registered/,
  )
})
