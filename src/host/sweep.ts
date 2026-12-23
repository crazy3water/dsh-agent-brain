/**
 * The sweep: finding the sessions that should be carrying a brain and are not.
 *
 * The plugin only hears about an agent when the agent is created, so a session
 * that was already running when the plugin loaded — or one that outlived a
 * reload of it — keeps its binding and silently loses its brain. The ledger
 * says one thing, the prompt says another, and nothing says so out loud.
 *
 * This module holds the decision, and nothing else: which of the live agents
 * need a brain. Deciding is separated from doing, because deciding is the part
 * that can be wrong in a way that matters (installing twice, or installing on
 * a session that never asked for one), and it is the part that is worth
 * testing.
 */

/** The little that is known about a live agent. */
export interface SweepableAgent {
  /** The agent's own id. */
  id: string
  /** The session the agent drives, when it has one. */
  session?: { id?: string }
}

/** What the sweep needs to know about the world. */
export interface SweepOptions<T extends SweepableAgent = SweepableAgent> {
  /** The live agents, as the agent registry reports them. */
  agents: readonly T[]
  /** Whether a session is bound to a brain. */
  hasBinding: (sessionId: string) => boolean
  /** Whether this agent already carries an injection. */
  alreadyInstalled: (agentId: string) => boolean
}

/** One agent that should be carrying a brain and is not. */
export interface MissedAgent<T extends SweepableAgent = SweepableAgent> {
  /** The agent. */
  agent: T
  /** The session it drives. */
  sessionId: string
}

/**
 * The agents that should be given a brain.
 *
 * Three rules, in this order:
 *
 * - an agent that already carries an injection is left alone — the sweep is
 *   idempotent, and re-installing would replace a healthy brain with the same
 *   healthy brain;
 * - an agent whose session is not bound to anything has no brain to be
 *   missing;
 * - an agent without a session id cannot be looked up, so it is left alone.
 *
 * @param options - the live agents and the two questions about them.
 * @returns the agents that need a brain, in the order they were listed.
 */
export function agentsMissingBrain<T extends SweepableAgent>(
  options: SweepOptions<T>,
): MissedAgent<T>[] {
  const missed: MissedAgent<T>[] = []
  for (const agent of options.agents) {
    if (!agent || typeof agent.id !== 'string') continue
    if (options.alreadyInstalled(agent.id)) continue
    const sessionId = agent.session?.id
    if (!sessionId) continue
    if (!options.hasBinding(sessionId)) continue
    missed.push({ agent, sessionId })
  }
  return missed
}
