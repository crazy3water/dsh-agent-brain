/**
 * Browser half of the brain.
 *
 * It contributes three things to the Web GUI:
 *
 * 1. a right-sidebar tab type — the brain manager;
 * 2. an entry in the composer dock — the brain of the session you are in;
 * 3. a button in the session header — the shortest way to the manager.
 *
 * Nothing here talks to the host directly: the panel and the pill go through
 * the IPC routes in `api.ts`.
 */
import type { Context } from '@deepseek-ai/cordis'
// These type-only imports load the `ctx.slots` and `ctx.sidebarRightTabs`
// declarations of the client packages the plugin rides on.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { reportClientError } from './api'
import { serviceOf, setClientContext } from './context'
import { BrainErrorBoundary } from './error-boundary'
import { BrainHeaderButton } from './header-button'
import { headerInjectFace, panelInjectFace } from './inject'
import { translate } from './i18n'
import { openBrainManager } from './manager'
import { BrainPanel } from './panel'
import type { BrainPanelProps } from './panel'
import { BrainPill } from './pill'
import { installStyles } from './styles'

/** Plugin identity inside the Web GUI. */
export const name = 'dsh-agent-brain'

/** The tab type id; the panel body registers under the same key. */
export const TAB_ID = 'dsh-agent-brain'

/** The tab kind; `openTab` names a tab of this kind. */
export const TAB_KIND = 'brain'

/** Position of the guide entry. */
const GUIDE_ORDER = 40

/**
 * Position of the composer pill.
 *
 * The chat contributes its own pills (`activity`, `usage`) with orders 0 and
 * 1; the brain sits after them, so the row reads usage first, identity last.
 */
const DOCK_ORDER = 2

/** Position of the header button among the session utilities. */
const HEADER_ORDER = 100

/**
 * The panel body, guarded.
 *
 * A render error inside the panel would otherwise leave the sidebar pane
 * empty; the boundary shows the failure on screen and reports it to the host.
 */
function GuardedPanel(props: BrainPanelProps): JSX.Element {
  return (
    <BrainErrorBoundary>
      <BrainPanel {...props} />
    </BrainErrorBoundary>
  )
}

/**
 * Install the client half.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => {
      installStyles()
      return () => {}
    },
    'brain: stylesheet',
  )

  // The plugin needs the slot registry and the session service. Both are
  // injected here, so the context the panel reads carries them: a direct
  // `ctx.sessions` on the outer context throws ("cannot get property
  // 'sessions' without inject") and would blank the sidebar pane.
  ctx.inject(['slots', 'sessions'], (ui) => {
    setClientContext(ui)

    // A one-line readiness report: whether the client half came up at all and
    // what it managed to register.
    ui.effect(() => {
      const timer = setTimeout(() => {
        const slots = ui.slots
        const entries = (name: string): unknown => {
          try {
            const list = slots?.entriesOfSlot?.(name as never) as unknown as
              | ReadonlyArray<{ options?: { key?: string; id?: string } }>
              | undefined
            return list?.map((entry) => entry.options?.key ?? entry.options?.id ?? '?') ?? null
          } catch {
            return null
          }
        }
        void reportClientError(
          'client-ready',
          JSON.stringify({
            tabType: TAB_ID,
            pane: entries('sidebar.right.pane.tab'),
            dock: entries('conversation.composer.dock'),
            header: entries('conversation.session.header.utilities'),
            hasSessions: Boolean(serviceOf(ui, 'sessions')),
            hasSidebarRight: Boolean(serviceOf(ui, 'sidebarRight')),
            hasSidebarRightTabs: Boolean(serviceOf(ui, 'sidebarRightTabs')),
            hasWorkspace: Boolean(serviceOf(ui, 'uiWorkspace')),
          }),
        ).catch(() => {})
      }, 1200)
      return () => {
        clearTimeout(timer)
      }
    }, 'brain: readiness report')

    // Stage one: what the tab type IS.
    ui.inject(['sidebarRightTabs'], (tabs) => {
      tabs.effect(
        () =>
          tabs.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            priority: 'extension',
            title: () => translate('tab.title'),
            guide: [
              {
                id: TAB_KIND,
                order: GUIDE_ORDER,
                title: () => translate('tab.guide'),
                description: () => translate('tab.guide.description'),
              },
            ],
          }),
        'brain: tab type',
      )
    })

    // Stage two: the body of that tab type.
    ui.slots.inject('sidebar.right.pane.tab', () =>
      ui.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          inject: () => panelInjectFace(),
        },
        GuardedPanel,
      ),
    )

    // The composer dock: the brain of the session you are typing in, sitting
    // in the same row as the harness' own usage pills.
    ui.slots.inject('conversation.composer.dock', () =>
      ui.slots.register(
        {
          name: 'conversation.composer.dock',
          id: TAB_ID,
          order: DOCK_ORDER,
        },
        BrainPill,
      ),
    )

    // The header button: the shortest way from a conversation to its brain.
    ui.slots.inject('conversation.session.header.utilities', () =>
      ui.slots.register(
        {
          name: 'conversation.session.header.utilities',
          id: TAB_ID,
          order: HEADER_ORDER,
          inject: () =>
            headerInjectFace((sessionId: SessionId) => {
              try {
                openBrainManager(String(sessionId))
              } catch (error) {
                ctx.logger?.warn?.(
                  'dsh-agent-brain: could not open the brain manager: %s',
                  (error as Error)?.message ?? String(error),
                )
              }
            }),
        },
        BrainHeaderButton,
      ),
    )
  })
}
