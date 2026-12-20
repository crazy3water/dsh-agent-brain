/**
 * An error boundary for the panel body.
 *
 * A React render error inside a slot body would otherwise leave the sidebar
 * pane empty, with the reason visible only in the browser console. The
 * boundary keeps the failure on screen and also forwards it to the host, so
 * the server log carries it too.
 */
import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { reportClientError } from './api'
import { translate } from './i18n'

/** What the boundary remembers about a failed render. */
interface BoundaryState {
  error: Error | null
  info: string
}

/**
 * Catch a render error, show it, and report it to the host.
 */
export class BrainErrorBoundary extends Component<
  { children: ReactNode },
  BoundaryState
> {
  constructor(props: { children: ReactNode }) {
    super(props)
    this.state = { error: null, info: '' }
  }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error, info: '' }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const details = `${error.message}\n${error.stack ?? ''}\n${info.componentStack ?? ''}`
    this.setState({ error, info: info.componentStack ?? '' })
    void reportClientError('panel-render', details)
  }

  override render(): ReactNode {
    const { error, info } = this.state
    if (!error) return this.props.children
    return (
      <div className="dsh-br-root">
        <div className="dsh-br-error">
          <strong>大脑面板渲染失败 / The brain panel failed to render</strong>
          <pre className="dsh-br-errorDetail">{error.message}</pre>
          {info ? <pre className="dsh-br-errorDetail">{info}</pre> : null}
          <button
            type="button"
            className="dsh-br-button"
            onClick={() => {
              this.setState({ error: null, info: '' })
            }}
          >
            {translate('panel.action.retry')}
          </button>
        </div>
      </div>
    )
  }
}
