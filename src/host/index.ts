/**
 * Host half of the brain.
 *
 * It owns four things:
 *
 * 1. the SQLite library (brains, session bindings, audit trail);
 * 2. the brain asset directories under `~/.agents/brain/<id>/`;
 * 3. the IPC bridge the sidebar panel talks to;
 * 4. the injection and the guard — the two ways the plugin reaches the model.
 *
 * The host half imports nothing but Node builtins at runtime: a plugin that is
 * installed in a profile cannot resolve `@deepseek-ai/*` packages, so every
 * such import is a type-only import that the bundler erases.
 */
import type { Context } from '@deepseek-ai/cordis'
// Loads the `agent/created`, `agent/disposed` and `session/event` declarations.
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import { SessionCoordinates } from './coordinates'
import {
  buildConsolidationPrompt,
  consolidationAmendments,
  parseConsolidationReply,
  selectConsolidationCandidates,
} from './dreaming/consolidate'
import { askDreamModel } from './dreaming/model'
import { openDatabase } from './db'
import { registerDreamTriggers } from './dreaming/triggers'
import { registerIpcRoutes } from './ipc'
import { installBrainInjection, registerBrainGuard } from './inject'
import { InjectionRegistry } from './injections'
import { BrainLibrary } from './library'
import type { ConsolidationOutcome } from './library'
import { registerMemoryTools } from './memory-tools'
import { databasePath, ledgerDir, resolveAgentsHome } from './paths'
import { SessionLocator } from './provenance'
import { BrainStore } from './store'
import { agentsMissingBrain } from './sweep'
import type { MemoryCard } from './card'

/** Plugin identity inside the harness. */
export const name = 'dsh-agent-brain'

/**
 * Host services this plugin needs.
 *
 * `connection` mounts the IPC routes, `tools` owns the guard. The agent
 * registry and the working-directory service are read defensively instead:
 * they are looked up when they are needed, and the plugin still works without
 * them.
 */
export const inject = ['connection', 'tools']

/**
 * Configuration of the plugin.
 *
 * Every field is optional so the plugin works with an empty configuration.
 */
export interface Config {
  /** Override for `$DSH_HOME`; the database lives under `<home>/storages/brain`. */
  home?: string
  /** Override for the agents home; the brain directories live under `<home>/brain`. */
  agentsHome?: string
  /** Override for the SQLite file path. */
  databasePath?: string
  /**
   * Turn the plugin off without removing it.
   *
   * With `enabled: false` the plugin registers nothing at all: no routes, no
   * guard, no listeners, no database.
   */
  enabled?: boolean
  /**
   * The hour of the night the brain dreams, in the host's local time.
   *
   * Default 3. Set it to a number outside 0–23 to switch the nightly dream
   * off.
   */
  dreamHour?: number
  /**
   * Turn the nightly dream off.
   *
   * Default false — the brain dreams every night unless it is told not to.
   */
  dreamNightly?: boolean
  /**
   * Dream when a session bound to a brain compacts its context.
   *
   * Default true. A long conversation is exactly when there is something to
   * consolidate.
   */
  dreamOnCompaction?: boolean
  /**
   * Ask a model what the rules cannot see.
   *
   * The rules know the clock, the length of a body and the name of a card.
   * They cannot tell that two memories with different titles are the same
   * thing. This switch turns on the second layer of the dream: the model is
   * shown the pairs the rules could not place, and everything it says lands
   * in the approval queue as a proposal.
   *
   * Default false. The second layer costs tokens, and a brain that spends
   * money without being told to is a brain nobody trusts.
   */
  dreamConsolidate?: boolean
  /**
   * The model the dream talks to.
   *
   * There is no default: a model is a bill, and the bill has a name on it.
   * Without this, the second layer stays off.
   */
  dreamModel?: string
  /**
   * The provider route the dream talks to.
   *
   * Defaults to the first route the harness has registered.
   */
  dreamProvider?: string
  /**
   * How many pairs of memories are shown to the model at most.
   *
   * Default 8. The model is expensive, and a night of dreaming should not
   * turn into a reading exercise.
   */
  dreamMaxPairs?: number
}

/**
 * The minimum an agent has to offer for the injection to be installed.
 */
interface AgentLike {
  readonly id: string
  readonly session: { readonly id: string }
  readonly ctx: Context
}

/**
 * Log a warning without ever letting the logger take the plugin down.
 */
function warn(ctx: Context, message: string, detail?: string): void {
  try {
    if (detail === undefined) ctx.logger?.warn?.(`dsh-agent-brain: ${message}`)
    else ctx.logger?.warn?.(`dsh-agent-brain: ${message}`, detail)
  } catch {
    // A logger that throws is not worth a second failure.
  }
}

/**
 * Build the second layer of the dream.
 *
 * The model is asked one question per dream: of these pairs of memories, which
 * are the same thing? Everything it answers is a proposal, and every proposal
 * waits in the same queue as the ones the rules made.
 *
 * The layer is off unless it is asked for *and* a model is named: a brain
 * that spends money without being told to is a brain nobody trusts.
 */
function buildConsolidator(
  ctx: Context,
  config?: Config,
): ((cards: MemoryCard[]) => Promise<ConsolidationOutcome>) | undefined {
  if (config?.dreamConsolidate !== true) return undefined
  const model = typeof config.dreamModel === 'string' ? config.dreamModel.trim() : ''
  if (!model) {
    ctx.logger?.warn?.(
      'dsh-agent-brain: the second layer of the dream is on, but no model was named, so it stays off.',
    )
    return undefined
  }
  const provider = typeof config.dreamProvider === 'string' ? config.dreamProvider.trim() : undefined
  const maxPairs =
    typeof config.dreamMaxPairs === 'number' && config.dreamMaxPairs > 0
      ? Math.floor(config.dreamMaxPairs)
      : undefined

  return async (cards: MemoryCard[]): Promise<ConsolidationOutcome> => {
    const candidates = selectConsolidationCandidates(cards, { maxPairs })
    if (candidates.length === 0) {
      return {
        amendments: [],
        notes: ['There was nothing the rules could not decide, so no model was asked.'],
      }
    }
    const prompt = buildConsolidationPrompt(candidates)
    const answer = await askDreamModel(ctx, { provider, model }, prompt)
    const result = parseConsolidationReply(answer.text, candidates)
    const amendments = consolidationAmendments(result, candidates)
    const notes = [
      `The model was asked about ${candidates.length} pair(s) of memories and proposed ${amendments.length}.`,
    ]
    for (const rejection of result.rejected.slice(0, 5)) notes.push(rejection)
    if (result.rejected.length > 5) {
      notes.push(`...and ${result.rejected.length - 5} more proposal(s) were dropped.`)
    }
    return { amendments, notes }
  }
}

/**
 * Install the plugin.
 */
export async function apply(ctx: Context, config?: Config): Promise<void> {
  if (config?.enabled === false) {
    ctx.logger?.info?.('dsh-agent-brain: disabled by configuration')
    return
  }

  const path =
    typeof config?.databasePath === 'string' && config.databasePath.trim()
      ? config.databasePath
      : databasePath(config?.home)

  const database = openDatabase({
    path,
    logger: {
      warn: (message: string) => {
        ctx.logger?.warn?.(`dsh-agent-brain: ${message}`)
      },
    },
  })

  const store = new BrainStore(database.db)
  /**
   * The brains that are reaching the model right now.
   *
   * The registry is the answer to "is this session actually carrying its
   * brain?", which the ledger alone cannot give: the ledger says what happened,
   * the registry says what is true.
   */
  const registry = new InjectionRegistry()
  const library = new BrainLibrary(store, {
    root: resolveAgentsHome(config?.agentsHome),
    // Where the conversations of this machine live: a card can say whether the
    // conversation it came from is still here, or only that the machine cannot
    // answer.
    locator: new SessionLocator({ home: config?.home }),
    injections: registry,
    // Where the ledger is, and where it is written out as files.
    databasePath: path,
    ledgerDir: ledgerDir(config?.home),
    logger: {
      warn: (message: string) => {
        ctx.logger?.warn?.(`dsh-agent-brain: ${message}`)
      },
    },
    consolidate: buildConsolidator(ctx, config),
  })

  /** The injection installed for each live agent. */
  const installed = new Map<string, () => void>()

  /**
   * Where in each conversation a memory came from.
   *
   * The host watches the session log and keeps the numbers; the model is
   * never asked to cite itself.
   */
  const coordinates = new SessionCoordinates()

  /**
   * Write down a session that is bound to a brain but is not carrying it.
   *
   * Only sessions that asked for a brain are written down. A session with no
   * binding has no brain to be absent from, and writing it down anyway would
   * turn the ledger into noise.
   */
  const reportAbsent = (sessionId: string, reason: string): void => {
    const binding = store.getBinding(sessionId)
    if (!binding) return
    try {
      store.appendAudit({
        kind: 'inject.absent',
        brainId: binding.brainId,
        sessionId,
        actor: 'system',
        detail: JSON.stringify({ reason }),
      })
    } catch (error) {
      warn(
        ctx,
        'the missing brain could not be written down',
        (error as Error)?.message ?? String(error),
      )
    }
  }

  /**
   * Install the brain of a session on its agent, if it has one.
   *
   * The answer is a yes or a no, because the caller has to know: a session
   * that is bound to a brain but is not carrying it is broken, and a broken
   * session has to be written down rather than looked healthy.
   */
  const installFor = (agent: AgentLike): boolean => {
    const sessionId = agent.session?.id ?? agent.id
    try {
      installed.get(agent.id)?.()
      installed.delete(agent.id)
      registry.released(sessionId)
      const dispose = installBrainInjection(ctx, store, agent, {
        onInstalled: info => registry.installed(info),
        onChannelState: state => registry.observed(sessionId, state),
        onUpdated: info => registry.updated(info.sessionId, info.changedAt),
      })
      if (dispose) {
        installed.set(agent.id, dispose)
        return true
      }
      reportAbsent(sessionId, 'the brain could not be injected')
      return false
    } catch (error) {
      const message = (error as Error)?.message ?? String(error)
      warn(ctx, 'the brain could not be injected', message)
      reportAbsent(sessionId, message)
      return false
    }
  }

  /**
   * Give every live session that carries a brain its brain.
   *
   * The plugin used to inject only into the sessions that started after it
   * loaded. A session that was already alive — or one that outlived a reload
   * of the plugin — kept its binding and lost its brain: the ledger said one
   * thing and the prompt said another, and nothing said so out loud. This
   * walks the live agents and closes that gap.
   */
  const sweep = (): void => {
    let live: AgentLike[] = []
    try {
      const agents = ctx.get?.('agents') as { list?: () => AgentLike[] } | undefined
      const listed = agents?.list?.()
      live = Array.isArray(listed) ? listed : []
    } catch (error) {
      warn(
        ctx,
        'the live sessions could not be listed',
        (error as Error)?.message ?? String(error),
      )
      return
    }
    const missed = agentsMissingBrain({
      agents: live,
      hasBinding: sessionId => store.getBinding(sessionId) !== undefined,
      alreadyInstalled: agentId => installed.has(agentId),
    })
    for (const { agent, sessionId } of missed) {
      const repaired = installFor(agent)
      if (!repaired) continue
      try {
        store.appendAudit({
          kind: 'inject.repaired',
          brainId: store.getBinding(sessionId)?.brainId ?? null,
          sessionId,
          actor: 'system',
          detail: JSON.stringify({
            reason: 'the session was already running when the brain arrived',
          }),
        })
      } catch {
        // The repair happened; failing to write it down does not undo it.
      }
    }
  }

  /**
   * Install the brain on a session whose agent already exists.
   */
  const installForSession = (sessionId: string): void => {
    try {
      const agents = ctx.get?.('agents') as
        | { get?: (id: string) => AgentLike | undefined }
        | undefined
      const agent = agents?.get?.(sessionId)
      if (agent) installFor(agent)
    } catch (error) {
      warn(ctx, 'the brain could not be bound', (error as Error)?.message ?? String(error))
    }
  }

  ctx.effect(() => {
    try {
      registerIpcRoutes(ctx, library, { onSessionBound: installForSession })
      const disposeGuard = registerBrainGuard(ctx, store)
      const disposeTools = registerMemoryTools(ctx, library, coordinates)

      /**
       * The night and the compaction.
       *
       * The brain dreams on its own; the model is never asked to decide that
       * it is time to forget.
       */
      const hour = config?.dreamHour
      const triggers = registerDreamTriggers(ctx, library, store, {
        hour: typeof hour === 'number' && hour >= 0 && hour <= 23 ? hour : undefined,
        nightly: config?.dreamNightly !== false,
        onCompaction: config?.dreamOnCompaction !== false,
        logger: {
          info: (message: string) => {
            ctx.logger?.info?.(message)
          },
          warn: (message: string) => {
            ctx.logger?.warn?.(message)
          },
        },
      })

      ctx.on('agent/created', (payload) => {
        installFor(payload.agent as unknown as AgentLike)
        return undefined
      })

      // The session log is the only place where "which message was that?"
      // has an answer, so the host keeps the coordinates itself.
      ctx.on('session/event', (session, event) => {
        try {
          coordinates.observe(session.id, event)
        } catch {
          // A coordinate that cannot be read costs the memory its source,
          // not the session.
        }
        return undefined
      })

      ctx.on('agent/disposed', (payload) => {
        try {
          installed.get(payload.agent.id)?.()
          installed.delete(payload.agent.id)
          registry.released(payload.agent.session?.id ?? payload.agent.id)
        } catch (error) {
          warn(
            ctx,
            'an injection could not be released',
            (error as Error)?.message ?? String(error),
          )
        }
        return undefined
      })

      /**
       * Repair the sessions that are already alive.
       *
       * A plugin that loads after its sessions are running never sees their
       * `agent/created` events, so those sessions kept their binding and lost
       * their brain. The sweep puts it back — and runs again if the agent
       * registry only shows up later.
       */
      sweep()
      try {
        ctx.inject(['agents'], () => {
          sweep()
        })
      } catch (error) {
        warn(
          ctx,
          'the live sessions could not be repaired',
          (error as Error)?.message ?? String(error),
        )
      }

      return () => {
        for (const dispose of installed.values()) {
          try {
            dispose()
          } catch {
            // Unloading is already tearing things down.
          }
        }
        installed.clear()
        triggers.dispose()
        disposeTools()
        disposeGuard()
      }
    } catch (error) {
      // A registration that failed must not leave the database open: the
      // effect never finishes, so its disposer is never installed.
      database.close()
      throw error
    }
  }, 'dsh-agent-brain: lifetime')

  ctx.logger?.info?.(
    `dsh-agent-brain: library ready at ${path} (schema v${database.version})`,
  )
}

export { BrainLibrary } from './library'
export { BrainStore } from './store'
export { openDatabase } from './db'
export { registerIpcRoutes } from './ipc'
export { installBrainInjection, registerBrainGuard, BRAIN_SECTION_NAME } from './inject'
export { LiveBrain } from './live-brain'
export type { LiveBrainChange, LiveBrainOptions } from './live-brain'
export { installChannelWatcher, BRAIN_CONTEXT_NAME } from './takeover'
export type { ChannelState, ChannelWatcher, ChannelWatcherOptions } from './takeover'
export { InjectionRegistry } from './injections'
export type { InjectionInfo, InjectionReason, InjectionRecord } from './injections'
export {
  brainTemplate,
  createBrainAssets,
  initBrainRepository,
  isGitRepository,
  makeBrainId,
  readBrainFile,
  writeBrainFile,
} from './brains'
export { databasePath, brainsRoot, ledgerDir, resolveAgentsHome, resolveDshHome } from './paths'
export { exportLedger, ledgerMonth } from './ledger'
export type { LedgerExportResult, LedgerRecord } from './ledger'
export {
  SessionLocator,
  decodeSessionSegment,
  encodeSessionSegment,
  resolveSessionRoot,
  sourceOrigin,
} from './provenance'
export type {
  CardSourceRef,
  SessionDirectoryEntry,
  SessionFileSystem,
  SessionLocation,
  SessionLocatorOptions,
  SessionProbe,
  SessionRootOptions,
  SourceOrigin,
} from './provenance'
export { PortabilityError, discoverBrains, packBrain, readBrainMeta, restoreBrain } from './portability'
export type {
  DiscoveredBrain,
  DiscoveredBrainMeta,
  DiscoveryReport,
  PackResult,
  RestoreResult,
} from './portability'
export {
  CARD_STATES,
  CARD_TYPES,
  applyPatch,
  cardSummary,
  makeCardId,
  parseCard,
  serializeCard,
  validateAmendment,
  validateProposal,
  validateSource,
} from './card'
export type {
  CardPatch,
  CardSource,
  CardState,
  CardType,
  MemoryCard,
  ProposalInput,
} from './card'
export { CardError } from './card-error'
export {
  INDEX_FILE,
  MEMORY_DIR,
  PROPOSALS_DIR,
  approveProposal,
  buildIndex,
  cardPath,
  commitBrain,
  draftAmendment,
  indexPath,
  listCards,
  memoryDir,
  projectionLines,
  proposalsDir,
  readCard,
  recallCard,
  rejectProposal,
  removeCard,
  setCardState,
  writeCard,
} from './cards'
export type { CardKind } from './cards'
export {
  DEFAULT_OVERSIZED_AFTER_CHARS,
  DEFAULT_STALE_AFTER_DAYS,
  dreamSource,
  keywords,
  makeAmendmentId,
  planDreaming,
} from './dreaming/pass'
export type {
  DreamAmendmentPlan,
  DreamDemotion,
  DreamFinding,
  DreamFindingKind,
  DreamOptions,
  DreamPlan,
} from './dreaming/pass'
export { runDreaming } from './dreaming/run'
export type { DreamResult, DreamRunOptions } from './dreaming/run'
export {
  CONSOLIDATION_SYSTEM_PROMPT,
  DEFAULT_MAX_PAIRS,
  DEFAULT_MIN_SCORE,
  buildConsolidationPrompt,
  consolidationAmendments,
  parseConsolidationReply,
  scorePair,
  selectConsolidationCandidates,
  tokenize,
} from './dreaming/consolidate'
export type {
  ConsolidationCandidate,
  ConsolidationKind,
  ConsolidationOptions,
  ConsolidationProposal,
  ConsolidationResult,
} from './dreaming/consolidate'
export { DEFAULT_DREAM_MAX_TOKENS, askDreamModel } from './dreaming/model'
export type { DreamModelAnswer, DreamModelConfig } from './dreaming/model'
export { DEFAULT_DREAM_HOUR, msUntilNextHour, registerDreamTriggers } from './dreaming/triggers'
export type { DreamTrigger, DreamTriggerOptions } from './dreaming/triggers'
export { registerMemoryTools } from './memory-tools'
export { agentsMissingBrain } from './sweep'
export type { MissedAgent, SweepOptions, SweepableAgent } from './sweep'
export { SessionCoordinates } from './coordinates'
export type { Coordinates } from './coordinates'
export {
  API_BASE,
  BRAIN_FILE_MAX_BYTES,
  BRAIN_FILE_NAME,
  BRAIN_INDEX_MAX_BYTES,
  META_FILE_NAME,
  brainMarker,
  buildBrainUpdateBlock,
  buildIndexBlock,
  buildInjectionBlock,
} from '../shared/protocol'
export type {
  BrainFileState,
  WireAuditEntry,
  WireAuditPage,
  WireBinding,
  WireBrain,
  WireBrainDetail,
  WireBrainExport,
  WireBrainImport,
  WireBrainScan,
  WireCard,
  WireDreamFinding,
  WireDreamPlan,
  WireDreamResult,
  WireInjectionStatus,
  WireLedgerExport,
  WireUnregisteredBrain,
} from '../shared/protocol'
