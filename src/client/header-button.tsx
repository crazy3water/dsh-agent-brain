/**
 * The session-header button: the shortest way from a conversation to its
 * brain.
 */
import { useEffect } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { reportClientError } from './api'
import { BrainIcon } from './icons'
import { translate } from './i18n'

/** Props the session-header seat hands to the component. */
export interface BrainHeaderButtonProps {
  /** Open the brain manager for a session. */
  open: (sessionId: SessionId) => void
  /** The session the header belongs to. */
  session?: { sessionId: string }
}

/**
 * The brain button in the session header.
 */
export function BrainHeaderButton(props: BrainHeaderButtonProps): JSX.Element {
  useEffect(() => {
    void reportClientError('header-button', 'the brain header button mounted', 'info')
  }, [])

  return (
    <button
      type="button"
      className="dsh-br-headerButton"
      title={translate('header.title')}
      onClick={() => {
        const sessionId = props.session?.sessionId
        if (!sessionId) return
        props.open(sessionId as SessionId)
      }}
    >
      <BrainIcon size={15} />
    </button>
  )
}
