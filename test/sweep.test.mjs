/**
 * The sweep: the sessions that should be carrying a brain and are not.
 *
 * The plugin only hears about an agent when the agent is created, so a session
 * that was already running when the plugin loaded keeps its binding and
 * silently loses its brain. These tests hold the decision the sweep makes:
 * which live agents need a brain, and — just as important — which ones must be
 * left alone.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { agentsMissingBrain } = await import('../lib/index.js')

/** A live agent, as the agent registry reports it. */
function agent(id, sessionId) {
  return { id, session: sessionId === undefined ? undefined : { id: sessionId } }
}

/** The sweep, with the two questions answered by plain maps. */
function sweep(agents, { bound = [], installed = [] } = {}) {
  return agentsMissingBrain({
    agents,
    hasBinding: sessionId => bound.includes(sessionId),
    alreadyInstalled: agentId => installed.includes(agentId),
  })
}

test('a bound session that is running without a brain is found', () => {
  const missed = sweep([agent('agent-1', 'session-1')], { bound: ['session-1'] })

  assert.equal(missed.length, 1)
  assert.equal(missed[0].agent.id, 'agent-1')
  assert.equal(missed[0].sessionId, 'session-1')
})

test('a session that already carries a brain is left alone', () => {
  const missed = sweep([agent('agent-1', 'session-1')], {
    bound: ['session-1'],
    installed: ['agent-1'],
  })

  assert.deepEqual(missed, [])
})

test('a session that was never bound has no brain to be missing', () => {
  const missed = sweep([agent('agent-1', 'session-1')], { bound: [] })

  assert.deepEqual(missed, [])
})

test('an agent without a session cannot be looked up, so it is left alone', () => {
  const missed = sweep([agent('agent-1')], { bound: ['agent-1'] })

  assert.deepEqual(missed, [])
})

test('only the sessions that are actually missing are returned', () => {
  const missed = sweep(
    [
      agent('agent-1', 'session-1'),
      agent('agent-2', 'session-2'),
      agent('agent-3', 'session-3'),
      agent('agent-4'),
    ],
    { bound: ['session-1', 'session-2', 'session-4'], installed: ['agent-2'] },
  )

  assert.deepEqual(
    missed.map((entry) => entry.agent.id),
    ['agent-1'],
  )
})

test('the sweep keeps the order the registry reported', () => {
  const missed = sweep(
    [agent('agent-1', 'session-1'), agent('agent-2', 'session-2')],
    { bound: ['session-1', 'session-2'] },
  )

  assert.deepEqual(
    missed.map((entry) => entry.sessionId),
    ['session-1', 'session-2'],
  )
})

test('a malformed entry does not stop the sweep', () => {
  const missed = sweep(
    [undefined, { id: 'agent-2', session: { id: 'session-2' } }],
    { bound: ['session-2'] },
  )

  assert.equal(missed.length, 1)
  assert.equal(missed[0].agent.id, 'agent-2')
})
