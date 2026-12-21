/**
 * The composer pill: the brain of the session you are typing in.
 *
 * This is the "cortex" made visible. The pill answers one question — *which
 * brain is speaking in this session* — and it answers it in the same row as
 * the harness' own usage pills, in the same visual language: an icon, a short
 * label, nothing else.
 *
 * The pill never edits the draft. The brain is injected into the system
 * prompt by the host half, so the composer stays exactly what the user wrote.
 */
import { useEffect, useState } from 'react'
import { useSyncExternalStore } from 'react'
// The session seat merges the session standard props (session id, session
// hook, projection hook) into every session-scoped slot component; this
// type-only import is what puts that merge into the program.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionIdOf } from '@deepseek-ai/dsh-client-ui-slots'
// The conversation seat declares the composer dock slot this pill lives in.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import * as api from './api'
import { getBrainVersion, subscribeBrainVersion } from './bus'
import { BrainIcon } from './icons'
import { translate } from './i18n'
import { openBrainManager } from './manager'
import type { WireBrain } from '../shared/protocol'

/** Props the composer-dock seat hands to the component. */
export interface BrainPillProps {
  /** The session the composer belongs to. */
  sessionId: SessionIdOf
}

/**
 * The brain pill.
 *
 * @param props - the session id the seat hands down.
 * @returns the pill element, or nothing when there is no session.
 */
export function BrainPill(props: BrainPillProps): JSX.Element | null {
  const { sessionId } = props
  const version = useSyncExternalStore(
    subscribeBrainVersion,
    getBrainVersion,
    getBrainVersion,
  )
  const [brain, setBrain] = useState<WireBrain | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!sessionId) {
      setBrain(null)
      return () => {
        cancelled = true
      }
    }
    void api
      .sessionBinding(String(sessionId))
      .then((value) => {
        if (cancelled) return
        setBrain(value.brain)
      })
      .catch(() => {
        if (cancelled) return
        setBrain(null)
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, version])

  if (!sessionId) return null

  const name = brain ? brain.name : translate('pill.none')

  return (
    <span className="dsh-br-pill-anchor" data-composer-stat="dsh-agent-brain">
      <button
        type="button"
        className={`dsh-br-pill${brain ? ' bound' : ' unbound'}`}
        aria-label={translate('pill.aria', { name })}
        title={translate('pill.hint')}
        onClick={() => openBrainManager(String(sessionId))}
      >
        <BrainIcon className="dsh-br-pill-icon" />
        <span className="dsh-br-pill-label">{name}</span>
      </button>
    </span>
  )
}
