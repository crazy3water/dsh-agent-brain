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
import { translate } from './i18n'
import type { WireAuditEntry, WireBrain, WireBrainDetail } from '../shared/protocol'

/** Props the sidebar seat hands to the panel body. */
export interface BrainPanelProps {
  /** The session the tab was opened for, when the caller named one. */
  sessionId?: string
}

/** What the create form holds. */
interface CreateState {
  name: string
  description: string
}

/** The audit kinds the panel knows how to name. */
const AUDIT_LABELS: Record<string, string> = {
  'brain.created': '大脑创建',
  'brain.updated': '大脑文件更新',
  'session.bound': '会话绑定',
  'session.unbound': '会话解绑',
  inject: '注入',
  'guard.block': '写入拦截',
}

/**
 * The brain manager panel.
 */
export function BrainPanel(props: BrainPanelProps): JSX.Element {
  const [brains, setBrains] = useState<WireBrain[]>([])
  const [audit, setAudit] = useState<WireAuditEntry[]>([])
  const [creating, setCreating] = useState<CreateState | null>(null)
  const [editing, setEditing] = useState<WireBrainDetail | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [hostUp, setHostUp] = useState<boolean | null>(null)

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
      const [rows, trail] = await Promise.all([api.listBrains(), api.listAudit({ limit: 40 })])
      setBrains(rows)
      setAudit(trail)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload, version])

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

  /** Release the brain of the session that is on screen. */
  const unbindCurrent = useCallback(() => {
    if (!currentSessionId) return
    void mutate(() => api.unbindSession(currentSessionId))
  }, [currentSessionId, mutate])

  const health = useMemo(() => {
    const state =
      hostUp === false
        ? translate('panel.health.off')
        : error
          ? translate('panel.health.error')
          : translate('panel.health.ok')
    return translate('panel.health', { count: brains.length, state })
  }, [brains.length, error, hostUp])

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
        <span className="dsh-br-chip">{health}</span>
      </div>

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

        {brains.map((brain) => (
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
              <button
                type="button"
                className="dsh-br-button"
                disabled={busy || !currentSessionId}
                onClick={() => bindCurrent(brain)}
              >
                {translate('panel.bound')}
              </button>
              <button
                type="button"
                className="dsh-br-button danger"
                disabled={busy || !currentSessionId}
                onClick={() => unbindCurrent()}
              >
                {translate('panel.action.unbind')}
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="dsh-br-card">
        <div className="dsh-br-title">{translate('panel.audit')}</div>
        {audit.length === 0 ? (
          <div className="dsh-br-hint">{translate('panel.auditEmpty')}</div>
        ) : (
          <div className="dsh-br-audit">
            {audit.map((entry) => (
              <div className="dsh-br-audit-row" key={entry.id}>
                <span className="dsh-br-audit-kind">
                  {AUDIT_LABELS[entry.kind] ?? entry.kind}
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
