/**
 * The brain manager: the right-sidebar tab body.
 *
 * It lists the brains, lets the user create one, edit its identity file,
 * start a session with it and read the audit trail. Every mutation goes to
 * the host over the IPC bridge; the panel never touches the database or a
 * brain directory itself.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSyncExternalStore } from 'react'
// Loads the `ctx.uiWorkspace` and `ctx.sessions` declarations of the client
// packages the plugin rides on.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import * as api from './api'
import { bumpBrainVersion, getBrainVersion, subscribeBrainVersion } from './bus'
import { getClientContext, serviceOf } from './context'
import { translate, translateOr } from './i18n'
import type {
  WireAuditEntry,
  WireBinding,
  WireBrain,
  WireBrainDetail,
  WireBrainScan,
  WireCard,
  WireDreamPlan,
  WireDreamResult,
  WireInjectionStatus,
} from '../shared/protocol'

/** Props the sidebar seat hands to the panel body. */
export interface BrainPanelProps {
  /** The session the tab was opened for, when the caller named one. */
  sessionId?: string
}

/**
 * The shape of the session list the panel reads titles from.
 *
 * The list is read through the service instead of through an imported type:
 * the client package that owns the type is not a dependency of this plugin,
 * and a panel that cannot name a session is still a panel that works.
 */
interface SessionListLike {
  getSnapshot(): {
    byId: Record<string, { displayTitle?: string; title?: string }>
  }
  subscribe(listener: () => void): () => void
}

/** The session list as it looks when there is none. */
const EMPTY_SESSION_LIST: { byId: Record<string, { displayTitle?: string; title?: string }> } = {
  byId: {},
}

/** What the create form holds. */
interface CreateState {
  name: string
  description: string
}

/**
 * The memory section: the approval queue and the memories of one brain.
 *
 * A proposal is the model's guess that something is worth keeping; a memory
 * is what a human decided. The queue is therefore the first thing shown, and
 * a proposal is shown with everything needed to rule on it: what it says, how
 * to check it, and where it came from.
 */
function MemorySection(props: {
  brain: WireBrain | null
  proposals: WireCard[]
  cards: WireCard[]
  busy: boolean
  rejecting: string | null
  rejectReason: string
  plan: WireDreamPlan | null
  result: WireDreamResult | null
  onRejectReason: (value: string) => void
  onStartReject: (id: string) => void
  onApprove: (proposal: WireCard) => void
  onReject: (proposal: WireCard) => void
  onPlanDream: () => void
  onRunDream: () => void
  onCloseDream: () => void
}): JSX.Element {
  const { brain, proposals, cards } = props

  return (
    <div className="dsh-br-card">
      <div className="dsh-br-card-head">
        <span className="dsh-br-title">{translate('panel.memory')}</span>
        {brain ? <span className="dsh-br-badge on">{brain.name}</span> : null}
      </div>

      {!brain ? <div className="dsh-br-hint">{translate('panel.memory.pick')}</div> : null}

      {brain ? (
        <>
          <div className="dsh-br-actions">
            <button
              type="button"
              className="dsh-br-button"
              disabled={props.busy}
              onClick={props.onPlanDream}
            >
              {translate('panel.action.dream')}
            </button>
          </div>

          {props.plan ? (
            <div className="dsh-br-card">
              <div className="dsh-br-card-head">
                <span className="dsh-br-title">{translate('panel.dream.plan')}</span>
                <span className="dsh-br-badge">
                  {translate('panel.dream.counts', {
                    demoted: props.plan.demotions.length,
                    proposed: props.plan.amendments.length,
                  })}
                </span>
              </div>
              {props.plan.findings.length === 0 ? (
                <div className="dsh-br-hint">{translate('panel.dream.empty')}</div>
              ) : (
                props.plan.findings.map((finding) => (
                  <div className="dsh-br-path" key={`${finding.kind}-${finding.cardId}`}>
                    {finding.kind}: {finding.detail}
                  </div>
                ))
              )}
              <div className="dsh-br-actions">
                <button
                  type="button"
                  className="dsh-br-button primary"
                  disabled={props.busy}
                  onClick={props.onRunDream}
                >
                  {translate('panel.action.dreamRun')}
                </button>
                <button
                  type="button"
                  className="dsh-br-button"
                  onClick={props.onCloseDream}
                >
                  {translate('panel.action.cancel')}
                </button>
              </div>
            </div>
          ) : null}

          {props.result ? (
            <div className="dsh-br-card">
              <div className="dsh-br-card-head">
                <span className="dsh-br-title">{translate('panel.dream.done')}</span>
                <span className="dsh-br-badge">
                  {translate('panel.dream.counts', {
                    demoted: props.result.demotions.length,
                    proposed: props.result.amendments.length,
                  })}
                </span>
              </div>
              {props.result.notes.map((note) => (
                <div className="dsh-br-path" key={note}>
                  {note}
                </div>
              ))}
            </div>
          ) : null}

          <div className="dsh-br-title">{translate('panel.proposals')}</div>
          {proposals.length === 0 ? (
            <div className="dsh-br-hint">{translate('panel.proposalsEmpty')}</div>
          ) : (
            proposals.map((proposal) => (
              <div className="dsh-br-card" key={proposal.id}>
                <div className="dsh-br-card-head">
                  <span className="dsh-br-title">{proposal.title}</span>
                  <span className="dsh-br-badge">{proposal.type}</span>
                </div>
                <div className="dsh-br-description">{proposal.body}</div>
                <div className="dsh-br-path">
                  {translate('panel.memory.aliases')}: {proposal.aliases.join(', ')}
                </div>
                <div className="dsh-br-path">
                  {translate('panel.memory.source')}: {proposal.source.session}
                  {proposal.source.messages.length
                    ? ` · ${proposal.source.messages.join('–')}`
                    : ''}
                </div>
                {proposal.sourceState === 'missing' ? (
                  <div className="dsh-br-warn">{translate('panel.memory.sourceMissing')}</div>
                ) : null}
                <div className="dsh-br-path">
                  {translate('panel.memory.verification')}: {proposal.verification}
                </div>
                <div className="dsh-br-path">
                  {translate('panel.memory.rationale')}: {proposal.rationale}
                </div>
                {props.rejecting === proposal.id ? (
                  <label className="dsh-br-field">
                    <span>{translate('panel.reject.reason')}</span>
                    <input
                      value={props.rejectReason}
                      onChange={(event) => props.onRejectReason(event.target.value)}
                    />
                  </label>
                ) : null}
                <div className="dsh-br-actions">
                  <button
                    type="button"
                    className="dsh-br-button primary"
                    disabled={props.busy}
                    onClick={() => props.onApprove(proposal)}
                  >
                    {translate('panel.action.approve')}
                  </button>
                  <button
                    type="button"
                    className="dsh-br-button danger"
                    disabled={props.busy || (props.rejecting === proposal.id && !props.rejectReason.trim())}
                    onClick={() =>
                      props.rejecting === proposal.id
                        ? props.onReject(proposal)
                        : props.onStartReject(proposal.id)
                    }
                  >
                    {translate('panel.action.reject')}
                  </button>
                </div>
              </div>
            ))
          )}

          <div className="dsh-br-title">{translate('panel.memories')}</div>
          {cards.length === 0 ? (
            <div className="dsh-br-hint">{translate('panel.memoriesEmpty')}</div>
          ) : (
            cards.map((card) => (
              <div className="dsh-br-card" key={card.id}>
                <div className="dsh-br-card-head">
                  <span className="dsh-br-title">{card.title}</span>
                  <span className="dsh-br-badge">{card.state}</span>
                </div>
                <div className="dsh-br-description">{card.body}</div>
                <div className="dsh-br-path">
                  {translate('panel.memory.aliases')}: {card.aliases.join(', ')}
                </div>
                <div className="dsh-br-path">
                  {translate('panel.memory.source')}: {card.source.session}
                  {card.source.messages.length ? ` · ${card.source.messages.join('–')}` : ''}
                </div>
                {card.sourceState === 'missing' ? (
                  <div className="dsh-br-warn">{translate('panel.memory.sourceMissing')}</div>
                ) : null}
                {card.approvedAt ? (
                  <div className="dsh-br-path">
                    {translate('panel.memory.approvedAt')}: {card.approvedAt}
                  </div>
                ) : null}
                <div className="dsh-br-path">
                  {translate('panel.memory.verification')}: {card.verification}
                </div>
              </div>
            ))
          )}
        </>
      ) : null}
    </div>
  )
}

/**
 * The brain manager panel.
 */
export function BrainPanel(props: BrainPanelProps): JSX.Element {
  const [brains, setBrains] = useState<WireBrain[]>([])
  const [audit, setAudit] = useState<WireAuditEntry[]>([])
  // How many records the ledger holds behind the page on screen. The trail
  // only grows, so a panel that shows forty rows without saying how many there
  // are in all reads as "this is everything" — which is the one thing it must
  // not say.
  const [auditTotal, setAuditTotal] = useState(0)
  // Where the ledger is, and where it is written out as files.
  const [ledgerPath, setLedgerPath] = useState('')
  const [ledgerDir, setLedgerDir] = useState('')
  // The binding of the session on screen. It decides which brain card offers
  // to bind and which one offers to let go.
  const [currentBinding, setCurrentBinding] = useState<WireBinding | null>(null)
  const [creating, setCreating] = useState<CreateState | null>(null)
  const [editing, setEditing] = useState<WireBrainDetail | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [hostUp, setHostUp] = useState<boolean | null>(null)
  // The memories of one brain: what is waiting for a decision, and what was
  // kept.
  const [memoryBrainId, setMemoryBrainId] = useState<string | null>(null)
  const [proposals, setProposals] = useState<WireCard[]>([])
  const [cards, setCards] = useState<WireCard[]>([])
  const [rejecting, setRejecting] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  // The dream: what it would change, and what it changed.
  const [dreamPlan, setDreamPlan] = useState<WireDreamPlan | null>(null)
  const [dreamResult, setDreamResult] = useState<WireDreamResult | null>(null)
  // Moving a brain between machines: what the disk holds that the library does
  // not know, and the archive being brought in.
  const [scan, setScan] = useState<WireBrainScan | null>(null)
  const [importing, setImporting] = useState(false)
  const [importPath, setImportPath] = useState('')
  // Whether the bound sessions are really carrying their brain. A binding is a
  // promise; this is the proof, and it changes on its own — a takeover
  // happens while nobody is looking at the panel.
  const [injections, setInjections] = useState<WireInjectionStatus[]>([])

  const version = useSyncExternalStore(
    subscribeBrainVersion,
    getBrainVersion,
    getBrainVersion,
  )

  const ctx = getClientContext()

  // The session the sidebar is showing. The right sidebar owns it, so ask it
  // rather than a session hook the panel may not be handed.
  const mountedSessionId = useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        const mounted = ctx.get('sidebarRight')?.mounted
        if (!mounted) return () => {}
        return mounted.subscribe(onChange)
      },
      [ctx],
    ),
    useCallback(() => {
      const value = ctx.get('sidebarRight')?.mounted?.getSnapshot()
      return typeof value === 'string' ? value : undefined
    }, [ctx]),
    () => undefined,
  )

  const currentSessionId = props.sessionId ?? mountedSessionId

  /**
   * The titles of the sessions, so that a session can be named.
   *
   * A session id is a name only the machine understands. The list of sessions
   * is the one place that knows what a session was about, so the panel reads
   * the title from there and shows the id only as the second half of the
   * label — a person who wants to be sure which session it is still gets to
   * be sure.
   */
  const sessionList = useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        const list = serviceOf<{ list?: SessionListLike }>(ctx, 'sessions')?.list
        if (!list) return () => {}
        return list.subscribe(onChange)
      },
      [ctx],
    ),
    useCallback(() => {
      const list = serviceOf<{ list?: SessionListLike }>(ctx, 'sessions')?.list
      return list?.getSnapshot() ?? EMPTY_SESSION_LIST
    }, [ctx]),
    () => EMPTY_SESSION_LIST,
  )

  /** The name of a session, as far as this machine knows it. */
  const sessionTitle = useCallback(
    (sessionId: string): string => {
      const row = sessionList.byId[sessionId]
      return row?.displayTitle ?? row?.title ?? sessionId
    },
    [sessionList],
  )

  // Ask the host whether it is up. A missing answer means the plugin is
  // switched off on the host side.
  useEffect(() => {
    let alive = true
    void api
      .hostState()
      .then(() => {
        if (alive) setHostUp(true)
      })
      .catch(() => {
        if (alive) setHostUp(false)
      })
    return () => {
      alive = false
    }
  }, [])

  /** Reload the library and the trail. */
  const reload = useCallback(async () => {
    try {
      const [rows, trail, state] = await Promise.all([
        api.listBrains(),
        api.listAudit({ limit: 40 }),
        api.hostState(),
      ])
      setBrains(rows)
      setAudit(trail.entries)
      setAuditTotal(trail.total)
      setLedgerPath(state.ledgerPath ?? '')
      setLedgerDir(state.ledgerDir ?? '')
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  /**
   * Watch whether the sessions are still carrying their brain.
   *
   * The question is asked on a timer rather than on every change of the
   * library, because the answer can change without anybody touching the
   * library: a preset's persona can take the prompt section away in the
   * middle of a conversation.
   */
  useEffect(() => {
    let alive = true
    const ask = async (): Promise<void> => {
      try {
        const rows = await api.injectionStatus()
        if (alive) setInjections(rows)
      } catch {
        // The host half is not answering; the panel keeps what it has.
      }
    }
    void ask()
    const timer = setInterval(() => {
      void ask()
    }, 5000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload, version])

  /**
   * Follow the brain of the session on screen.
   *
   * The panel opens on the memories of the brain the session is bound to: the
   * queue the user has to rule on belongs to the brain in use, not to the one
   * they happened to create last.
   */
  useEffect(() => {
    if (!currentSessionId) {
      setCurrentBinding(null)
      return
    }
    let alive = true
    void api
      .sessionBinding(currentSessionId)
      .then(({ binding, brain }) => {
        if (!alive) return
        setCurrentBinding(binding)
        if (brain) setMemoryBrainId((current) => current ?? brain.id)
      })
      .catch(() => {
        // A session without a binding is normal; nothing to follow.
        if (alive) setCurrentBinding(null)
      })
    return () => {
      alive = false
    }
  }, [currentSessionId, version])

  /** Load the proposals and the memories of the selected brain. */
  useEffect(() => {
    // A plan belongs to the brain it was made for; looking at another brain
    // must not show the first one's dream.
    setDreamPlan(null)
    setDreamResult(null)
    if (!memoryBrainId) {
      setProposals([])
      setCards([])
      return
    }
    let alive = true
    void (async () => {
      try {
        const [pending, kept] = await Promise.all([
          api.listProposals(memoryBrainId),
          api.listCards(memoryBrainId),
        ])
        if (!alive) return
        setProposals(pending)
        setCards(kept)
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()
    return () => {
      alive = false
    }
  }, [memoryBrainId, version])

  /** Run one host mutation, then refresh. */
  const mutate = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy(true)
      try {
        await action()
        bumpBrainVersion()
        await reload()
        setError(null)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        setBusy(false)
      }
    },
    [reload],
  )

  /** Create a brain. */
  const create = useCallback(() => {
    if (!creating) return
    const name = creating.name.trim()
    if (!name) return
    void mutate(async () => {
      const brain = await api.createBrain({ name, description: creating.description.trim() })
      setCreating(null)
      setNotice(translate('panel.created', { name: brain.name }))
    })
  }, [creating, mutate])

  /** Open the editor for one brain. */
  const edit = useCallback((brain: WireBrain) => {
    void (async () => {
      try {
        const detail = await api.getBrain(brain.id)
        setEditing(detail)
        setDraft(detail.content)
        setError(null)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()
  }, [])

  /** Save the editor. */
  const save = useCallback(() => {
    if (!editing) return
    void mutate(async () => {
      await api.updateBrainFile(editing.id, draft)
      setEditing(null)
    })
  }, [draft, editing, mutate])

  /**
   * Start a session with one brain and open it.
   *
   * The brain is bound before the session is opened, so the agent already
   * carries the brain when its first turn is composed.
   */
  const newSession = useCallback(
    (brain: WireBrain) => {
      void (async () => {
        setBusy(true)
        try {
          const sessions = serviceOf<{
            create(opts?: { workspaceId?: string }): Promise<string>
          }>(ctx, 'sessions')
          if (!sessions) throw new Error(translate('panel.error.noSessionService'))
          const created = await sessions.create()
          await api.bindSession(String(created), brain.id)
          bumpBrainVersion()
          await reload()
          setError(null)
          setNotice(translate('panel.sessionCreated', { name: brain.name }))
          try {
            serviceOf<{ openSession(target: unknown): void }>(ctx, 'uiWorkspace')?.openSession(
              created,
            )
          } catch {
            // The session exists even when the navigation refuses to open it.
          }
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusy(false)
        }
      })()
    },
    [ctx, reload],
  )

  /** Bind the session that is on screen to one brain. */
  const bindCurrent = useCallback(
    (brain: WireBrain) => {
      if (!currentSessionId) return
      void mutate(() => api.bindSession(currentSessionId, brain.id))
    },
    [currentSessionId, mutate],
  )

  /** Open a session in the workspace. */
  const openSession = useCallback(
    (sessionId: string) => {
      try {
        serviceOf<{ openSession(target: unknown): void }>(ctx, 'uiWorkspace')?.openSession(sessionId)
      } catch {
        // Navigation may refuse; the binding is unaffected by that.
      }
    },
    [ctx],
  )

  /** Let one session go of its brain. */
  const releaseSession = useCallback(
    (sessionId: string) => {
      void mutate(() => api.unbindSession(sessionId))
    },
    [mutate],
  )

  /**
   * Write the ledger out as files.
   *
   * The database grows with every record and is not something a person reads.
   * The export is the readable copy, split by month so that no single file
   * becomes the thing that cannot be opened.
   */
  const exportLedger = useCallback(() => {
    void mutate(async () => {
      const result = await api.exportLedger()
      setNotice(
        translate('panel.audit.exported', {
          files: result.files.length,
          entries: result.entries,
          dir: result.dir,
        }),
      )
    })
  }, [mutate])

  /** Keep a proposal: it becomes a memory of the brain. */
  const approve = useCallback(
    (proposal: WireCard) => {
      if (!memoryBrainId) return
      void mutate(async () => {
        await api.approveProposal(memoryBrainId, proposal.id)
        setNotice(translate('panel.memory.approved', { title: proposal.title }))
      })
    },
    [memoryBrainId, mutate],
  )

  /** Discard a proposal, with the reason kept next to it. */
  const reject = useCallback(
    (proposal: WireCard) => {
      if (!memoryBrainId) return
      const reason = rejectReason.trim()
      if (!reason) return
      void mutate(async () => {
        await api.rejectProposal(memoryBrainId, proposal.id, reason)
        setRejecting(null)
        setRejectReason('')
        setNotice(translate('panel.memory.rejected'))
      })
    },
    [memoryBrainId, mutate, rejectReason],
  )

  /**
   * Look at what a dream would change, without changing it.
   *
   * The plan is shown before anything happens: a dream decides what the brain
   * forgets, and that decision belongs to the person who owns the brain.
   */
  const planDream = useCallback(() => {
    if (!memoryBrainId) return
    void (async () => {
      try {
        const plan = await api.dreamPlan(memoryBrainId)
        setDreamPlan(plan)
        setDreamResult(null)
        setError(null)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()
  }, [memoryBrainId])

  /** Run the dream that was just shown. */
  const runDream = useCallback(() => {
    if (!memoryBrainId) return
    void mutate(async () => {
      const result = await api.dream(memoryBrainId)
      setDreamResult(result)
      setDreamPlan(null)
      setNotice(
        translate('panel.dream.done', {
          demoted: result.demotions.length,
          proposed: result.amendments.length,
        }),
      )
    })
  }, [memoryBrainId, mutate])

  /**
   * Look at what the disk holds that the library does not know.
   *
   * A brain is a directory, and the library is a table of directories. Copy a
   * brain to another machine and the directory arrives complete while the row
   * that names it does not — so the scan looks for exactly that gap.
   */
  const scanDisk = useCallback(() => {
    void (async () => {
      try {
        const result = await api.scanBrains()
        setScan(result)
        setError(null)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()
  }, [])

  /** Register the brains that are on disk but not in the library. */
  const adopt = useCallback(() => {
    void mutate(async () => {
      const result = await api.adoptBrains()
      setNotice(
        translate('panel.adopted', {
          count: result.registered.length,
          name: result.registered.map((brain) => brain.name).join(', '),
        }),
      )
      setScan(null)
    })
  }, [mutate])

  /** Write one brain down as a single archive. */
  const exportBrain = useCallback(
    (brain: WireBrain) => {
      void mutate(async () => {
        const result = await api.exportBrain(brain.id)
        setNotice(
          translate('panel.exported', { name: brain.name, path: result.path }),
        )
      })
    },
    [mutate],
  )

  /** Bring a brain back from an archive on this machine. */
  const importBrain = useCallback(() => {
    const path = importPath.trim()
    if (!path) return
    void mutate(async () => {
      const result = await api.importBrain({ path })
      setNotice(
        translate('panel.imported', { name: result.name, count: result.files }),
      )
      setImporting(false)
      setImportPath('')
      setScan(null)
    })
  }, [importPath, mutate])

  const health = useMemo(() => {
    const state =
      hostUp === false
        ? translate('panel.health.off')
        : error
          ? translate('panel.health.error')
          : translate('panel.health.ok')
    return translate('panel.health', { count: brains.length, state })
  }, [brains.length, error, hostUp])

  const selectedBrain = useMemo(
    () => brains.find((brain) => brain.id === memoryBrainId) ?? null,
    [brains, memoryBrainId],
  )

  return (
    <div className="dsh-br-root">
      <div className="dsh-br-toolbar">
        <button
          type="button"
          className="dsh-br-button primary"
          disabled={busy}
          onClick={() => setCreating({ name: '', description: '' })}
        >
          {translate('panel.new')}
        </button>
        <button type="button" className="dsh-br-button" disabled={busy} onClick={scanDisk}>
          {translate('panel.action.scan')}
        </button>
        <button
          type="button"
          className="dsh-br-button"
          disabled={busy}
          onClick={() => setImporting((value) => !value)}
        >
          {translate('panel.action.import')}
        </button>
        <span className="dsh-br-chip">{health}</span>
      </div>

      {scan ? (
        <div className="dsh-br-card">
          <div className="dsh-br-card-head">
            <span className="dsh-br-title">{translate('panel.scan.title')}</span>
            <span className="dsh-br-badge">{scan.registered}</span>
          </div>
          {scan.unregistered.length === 0 ? (
            <div className="dsh-br-hint">{translate('panel.scan.none')}</div>
          ) : (
            <>
              <div className="dsh-br-hint">{translate('panel.scan.unregistered')}</div>
              {scan.unregistered.map((brain) => (
                <div className="dsh-br-path" key={brain.root}>
                  {brain.name} · {brain.root}
                </div>
              ))}
              <div className="dsh-br-actions">
                <button
                  type="button"
                  className="dsh-br-button primary"
                  disabled={busy}
                  onClick={adopt}
                >
                  {translate('panel.action.adopt')}
                </button>
              </div>
            </>
          )}
          {scan.missing.length === 0 ? null : (
            <>
              <div className="dsh-br-hint">{translate('panel.scan.missing')}</div>
              {scan.missing.map((brain) => (
                <div className="dsh-br-warn" key={brain.root}>
                  {brain.name} · {brain.root}
                </div>
              ))}
            </>
          )}
        </div>
      ) : null}

      {importing ? (
        <div className="dsh-br-card">
          <div className="dsh-br-title">{translate('panel.import.title')}</div>
          <div className="dsh-br-hint">{translate('panel.import.hint')}</div>
          <label className="dsh-br-field">
            <span>{translate('panel.import.path')}</span>
            <input
              value={importPath}
              autoFocus
              placeholder={translate('panel.import.placeholder')}
              onChange={(event) => setImportPath(event.target.value)}
            />
          </label>
          <div className="dsh-br-actions">
            <button
              type="button"
              className="dsh-br-button primary"
              disabled={busy || !importPath.trim()}
              onClick={importBrain}
            >
              {translate('panel.action.import')}
            </button>
            <button
              type="button"
              className="dsh-br-button"
              onClick={() => {
                setImporting(false)
                setImportPath('')
              }}
            >
              {translate('panel.action.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      {notice ? <div className="dsh-br-notice">{notice}</div> : null}
      {error ? <div className="dsh-br-error">{error}</div> : null}

      {creating ? (
        <div className="dsh-br-card">
          <label className="dsh-br-field">
            <span>{translate('panel.name')}</span>
            <input
              value={creating.name}
              autoFocus
              placeholder={translate('panel.nameHint')}
              onChange={(event) =>
                setCreating({ ...creating, name: event.target.value })
              }
            />
          </label>
          <label className="dsh-br-field">
            <span>{translate('panel.description')}</span>
            <input
              value={creating.description}
              onChange={(event) =>
                setCreating({ ...creating, description: event.target.value })
              }
            />
          </label>
          <div className="dsh-br-actions">
            <button
              type="button"
              className="dsh-br-button primary"
              disabled={busy || !creating.name.trim()}
              onClick={create}
            >
              {translate('panel.action.create')}
            </button>
            <button
              type="button"
              className="dsh-br-button"
              onClick={() => setCreating(null)}
            >
              {translate('panel.action.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      {editing ? (
        <div className="dsh-br-card">
          <div className="dsh-br-title">{editing.name}</div>
          <div className="dsh-br-hint">{translate('panel.editorHint')}</div>
          <label className="dsh-br-field">
            <span>{translate('panel.editor')}</span>
            <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
          </label>
          <div className="dsh-br-actions">
            <button
              type="button"
              className="dsh-br-button primary"
              disabled={busy}
              onClick={save}
            >
              {translate('panel.action.save')}
            </button>
            <button
              type="button"
              className="dsh-br-button"
              onClick={() => setEditing(null)}
            >
              {translate('panel.action.close')}
            </button>
          </div>
        </div>
      ) : null}

      <div className="dsh-br-list">
        {brains.length === 0 ? <div className="dsh-br-empty">{translate('panel.empty')}</div> : null}

        {brains.map((brain) => {
          // The binding of the session on screen decides what this card can
          // offer. A card that carries a brain the session is already bound to
          // says so and offers to let go; a card carrying any other brain
          // says that the session has already made its choice, because a
          // binding cannot be moved to another brain.
          const boundHere = currentBinding?.brainId === brain.id
          const boundElsewhere = currentBinding !== null && !boundHere
          const boundBrainName =
            brains.find((entry) => entry.id === currentBinding?.brainId)?.name ?? ''
          return (
            <div className="dsh-br-card" key={brain.id}>
              <div className="dsh-br-card-head">
                <span className="dsh-br-title">{brain.name}</span>
                <span className={`dsh-br-badge${brain.git ? ' on' : ''}`}>
                  {brain.git ? translate('panel.gitYes') : translate('panel.gitNo')}
                </span>
              </div>
              {brain.description ? (
                <div className="dsh-br-description">{brain.description}</div>
              ) : null}
              <div className="dsh-br-path">
                {translate('panel.path')}: {brain.root}
              </div>
              {boundHere ? (
                <div className="dsh-br-hint">
                  {translate('panel.boundHere', { session: sessionTitle(currentBinding.sessionId) })}
                </div>
              ) : null}
              {boundElsewhere ? (
                <div className="dsh-br-hint">
                  {translate('panel.boundElsewhere', { name: boundBrainName })}
                </div>
              ) : null}
              <div className="dsh-br-actions">
                <button
                  type="button"
                  className="dsh-br-button primary"
                  disabled={busy}
                  onClick={() => newSession(brain)}
                >
                  {translate('panel.action.newSession')}
                </button>
                <button
                  type="button"
                  className="dsh-br-button"
                  disabled={busy}
                  onClick={() => edit(brain)}
                >
                  {translate('panel.action.edit')}
                </button>
                {boundHere ? (
                  <button
                    type="button"
                    className="dsh-br-button"
                    title={translate('panel.bound.title')}
                    disabled={busy}
                    onClick={() => openSession(currentBinding.sessionId)}
                  >
                    {translate('panel.bound')}
                  </button>
                ) : null}
                {boundHere ? (
                  <button
                    type="button"
                    className="dsh-br-button danger"
                    disabled={busy}
                    onClick={() => releaseSession(currentBinding.sessionId)}
                  >
                    {translate('panel.action.unbind')}
                  </button>
                ) : null}
                {!currentBinding && currentSessionId ? (
                  <button
                    type="button"
                    className="dsh-br-button"
                    disabled={busy}
                    onClick={() => bindCurrent(brain)}
                  >
                    {translate('panel.action.bind')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="dsh-br-button"
                  onClick={() => setMemoryBrainId(brain.id)}
                >
                  {translate('panel.action.memories')}
                </button>
                <button
                  type="button"
                  className="dsh-br-button"
                  disabled={busy}
                  onClick={() => exportBrain(brain)}
                >
                  {translate('panel.action.export')}
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="dsh-br-card">
        <div className="dsh-br-card-head">
          <span className="dsh-br-title">{translate('panel.injections')}</span>
          <span className="dsh-br-badge">{injections.length}</span>
        </div>
        {injections.length === 0 ? (
          <div className="dsh-br-hint">{translate('panel.injectionsEmpty')}</div>
        ) : (
          injections.map((row) => (
            <div className="dsh-br-card" key={row.sessionId}>
              <div className="dsh-br-card-head">
                <span className="dsh-br-title">{row.brainName}</span>
                <span className={`dsh-br-badge${row.injected ? ' on' : ''}`}>
                  {row.injected
                    ? translate('panel.injection.on')
                    : translate('panel.injection.off')}
                </span>
              </div>
              <div className="dsh-br-session">
                <button
                  type="button"
                  className="dsh-br-link"
                  title={row.sessionId}
                  onClick={() => openSession(row.sessionId)}
                >
                  {sessionTitle(row.sessionId)}
                </button>
                <span className="dsh-br-path">{row.sessionId}</span>
              </div>
              <div className="dsh-br-actions">
                <button
                  type="button"
                  className="dsh-br-button"
                  disabled={busy}
                  onClick={() => openSession(row.sessionId)}
                >
                  {translate('panel.action.openSession')}
                </button>
                <button
                  type="button"
                  className="dsh-br-button danger"
                  disabled={busy}
                  onClick={() => releaseSession(row.sessionId)}
                >
                  {translate('panel.action.unbindSession')}
                </button>
              </div>
              {row.injected && typeof row.bytes === 'number' ? (
                <div className="dsh-br-path">
                  {translate('panel.injection.size', { size: row.bytes })}
                  {row.injectedAt
                    ? ` · ${translate('panel.injection.since', {
                        when: new Date(row.injectedAt).toLocaleString(),
                      })}`
                    : ''}
                </div>
              ) : null}
              {row.updatedAt ? (
                <div className="dsh-br-hint">
                  {translate('panel.injection.updated', {
                    when: new Date(row.updatedAt).toLocaleString(),
                  })}
                </div>
              ) : null}
              {row.reason ? (
                <div className="dsh-br-warn">
                  {translate(`panel.injection.reason.${row.reason}`)}
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>

      <MemorySection
        brain={selectedBrain}
        proposals={proposals}
        cards={cards}
        busy={busy}
        rejecting={rejecting}
        rejectReason={rejectReason}
        plan={dreamPlan}
        result={dreamResult}
        onRejectReason={setRejectReason}
        onStartReject={(id) => {
          setRejecting(id)
          setRejectReason('')
        }}
        onApprove={approve}
        onReject={reject}
        onPlanDream={planDream}
        onRunDream={runDream}
        onCloseDream={() => {
          setDreamPlan(null)
          setDreamResult(null)
        }}
      />

      <div className="dsh-br-card">
        <div className="dsh-br-card-head">
          <span className="dsh-br-title">{translate('panel.audit')}</span>
          <span className="dsh-br-badge">{auditTotal}</span>
        </div>
        <div className="dsh-br-hint">
          {translate('panel.audit.count', { shown: audit.length, total: auditTotal })}
        </div>
        {ledgerPath ? (
          <div className="dsh-br-path">
            {translate('panel.audit.location')}: {ledgerPath}
          </div>
        ) : null}
        {ledgerDir ? (
          <div className="dsh-br-path">
            {translate('panel.audit.exportDir')}: {ledgerDir}
          </div>
        ) : null}
        <div className="dsh-br-actions">
          <button type="button" className="dsh-br-button" disabled={busy} onClick={exportLedger}>
            {translate('panel.action.exportLedger')}
          </button>
        </div>
        {audit.length === 0 ? (
          <div className="dsh-br-hint">{translate('panel.auditEmpty')}</div>
        ) : (
          <div className="dsh-br-audit">
            {audit.map((entry) => (
              <div className="dsh-br-audit-row" key={entry.id}>
                <span className="dsh-br-audit-kind">
                  {translateOr(`audit.${entry.kind}`, entry.kind)}
                </span>
                <span className="dsh-br-audit-detail">
                  {entry.brainId ?? ''} {entry.detail ?? ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
