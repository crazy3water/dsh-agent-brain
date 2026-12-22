/**
 * When the brain dreams.
 *
 * A brain that only dreams when somebody presses a button is a brain with a
 * memory, not a brain. So the host dreams on its own: at night, and when a
 * conversation grows long enough to be compacted.
 *
 * These tests pin the two things that make that safe. The clock belongs to
 * the host — the model is never asked to decide that it is time to forget —
 * and one long conversation cannot start a dozen dreams.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const {
  BrainLibrary,
  BrainStore,
  DEFAULT_DREAM_HOUR,
  msUntilNextHour,
  openDatabase,
  registerDreamTriggers,
} = await import('../lib/index.js')

/** A host context with a timer service and a session log. */
function fakeContext() {
  /** The timers the plugin armed. */
  const timers = []
  /** The session listeners the plugin registered. */
  const listeners = new Map()

  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get(name) {
      if (name === 'timer') {
        return {
          timeout(callback, delay) {
            timers.push({ callback, delay })
            return () => {}
          },
        }
      }
      return undefined
    },
    on(name, listener) {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {
        const current = listeners.get(name) ?? []
        const index = current.indexOf(listener)
        if (index >= 0) current.splice(index, 1)
      }
    },
  }

  /** Fire a session event at every listener of the plugin. */
  const emitSessionEvent = (session, event) => {
    for (const listener of [...(listeners.get('session/event') ?? [])]) {
      listener(session, event)
    }
  }

  return { ctx, timers, listeners, emitSessionEvent }
}

/** A library, a store and a brain with one session bound to it. */
async function withBrain(run, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-brain-trigger-'))
  const database = openDatabase({ path: join(directory, 'brain.db') })
  const store = new BrainStore(database.db)
  const library = new BrainLibrary(store, { root: join(directory, 'brains') })
  const { ctx, timers, listeners, emitSessionEvent } = fakeContext()
  const brain = library.createBrain({ name: 'Editor', description: 'drafts' })
  if (options.bound !== false) library.bindSession('session-1', brain.id)

  const triggers = registerDreamTriggers(ctx, library, store, {
    hour: 3,
    nightly: options.nightly !== false,
    onCompaction: options.onCompaction !== false,
    minIntervalMinutes: options.minIntervalMinutes ?? 60,
    logger: { info() {}, warn() {} },
  })

  /** How often the brain was dreamed over. */
  const dreams = () =>
    store.listAudit({ brainId: brain.id }).filter((entry) => entry.kind === 'memory.dreamed')

  try {
    await run({ ctx, timers, listeners, emitSessionEvent, triggers, library, store, brain, dreams })
  } finally {
    triggers.dispose()
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
}

test('the next night is always in the future', () => {
  const twoOClock = new Date(2026, 0, 1, 2, 0, 0)
  assert.equal(msUntilNextHour(3, twoOClock), 60 * 60 * 1000)

  // Exactly three o'clock: the next night is tomorrow, not this very second.
  const threeOClock = new Date(2026, 0, 1, 3, 0, 0)
  assert.equal(msUntilNextHour(3, threeOClock), 24 * 60 * 60 * 1000)

  const halfNight = new Date(2026, 0, 1, 23, 30, 0)
  assert.equal(msUntilNextHour(3, halfNight), 3.5 * 60 * 60 * 1000)

  assert.equal(DEFAULT_DREAM_HOUR, 3)
})

test('the brain dreams at night without anybody asking', async () => {
  await withBrain(
    async ({ timers, triggers, dreams }) => {
      assert.equal(timers.length, 1, 'the night is armed once')
      assert.ok(triggers.nextNight() !== undefined, 'the next night is known')

      // The night comes.
      timers[0].callback()
      await triggers.pending()

      assert.equal(dreams().length, 1, 'the brain was dreamed over')
      assert.equal(timers.length, 2, 'the next night is armed again')
      // The night re-arms for the next three o'clock, counted from now: a
      // dream that runs late does not push the next one to the minute.
      const expected = msUntilNextHour(3)
      assert.ok(
        Math.abs(timers[1].delay - expected) < 5_000,
        `the next night is armed for the next three o'clock (${timers[1].delay} vs ${expected})`,
      )
    },
    { bound: false },
  )
})

test('the nightly dream can be switched off', async () => {
  await withBrain(
    async ({ timers, dreams }) => {
      assert.equal(timers.length, 0, 'no night is armed')
      assert.equal(dreams().length, 0)
    },
    { nightly: false, bound: false },
  )
})

test('a compaction makes the brain of that session dream', async () => {
  await withBrain(
    async ({ emitSessionEvent, dreams, triggers }) => {
      assert.equal(dreams().length, 0)

      emitSessionEvent({ id: 'session-1' }, { type: 'compaction/summary' })
      // The dream runs after the event, so that the compaction is not slowed
      // down by a few git commands.
      await new Promise((resolve) => setImmediate(resolve))
      await triggers.pending()

      assert.equal(dreams().length, 1, 'the brain of the compacted session dreamed')
    },
    { nightly: false },
  )
})

test('the compaction of a session without a brain dreams nothing', async () => {
  await withBrain(
    async ({ emitSessionEvent, dreams, triggers }) => {
      emitSessionEvent({ id: 'session-without-brain' }, { type: 'compaction/summary' })
      await new Promise((resolve) => setImmediate(resolve))
      await triggers.pending()
      assert.equal(dreams().length, 0)
    },
    { nightly: false, bound: false },
  )
})

test('one long conversation cannot start a dozen dreams', async () => {
  await withBrain(
    async ({ emitSessionEvent, dreams, triggers }) => {
      emitSessionEvent({ id: 'session-1' }, { type: 'compaction/summary' })
      await new Promise((resolve) => setImmediate(resolve))
      await triggers.pending()
      emitSessionEvent({ id: 'session-1' }, { type: 'compaction/summary' })
      await new Promise((resolve) => setImmediate(resolve))
      await triggers.pending()
      emitSessionEvent({ id: 'session-1' }, { type: 'compaction/summary' })
      await new Promise((resolve) => setImmediate(resolve))
      await triggers.pending()

      assert.equal(dreams().length, 1, 'only the first compaction dreams')
    },
    { nightly: false },
  )
})

test('other session events do not make the brain dream', async () => {
  await withBrain(
    async ({ emitSessionEvent, dreams, triggers }) => {
      emitSessionEvent({ id: 'session-1' }, { type: 'user/message' })
      emitSessionEvent({ id: 'session-1' }, { type: 'assistant/message' })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(dreams().length, 0)
    },
    { nightly: false },
  )
})

test('a disposed trigger stops dreaming', async () => {
  await withBrain(
    async ({ triggers, emitSessionEvent, dreams }) => {
      triggers.dispose()
      emitSessionEvent({ id: 'session-1' }, { type: 'compaction/summary' })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(dreams().length, 0)
    },
    { nightly: false },
  )
})
