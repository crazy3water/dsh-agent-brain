/**
 * Opening the brain manager.
 *
 * Two seats in the UI lead to the manager — the composer pill and the session
 * header button — and both ask the right sidebar for the same tab. The
 * request lives here so the two seats cannot drift apart.
 */
import { getClientContext, serviceOf } from './context'

/** The tab kind the manager registers under. */
const TAB_KIND = 'brain'

/**
 * Open the brain manager in the right sidebar.
 *
 * A missing sidebar is not an error worth throwing over: the tab is still
 * registered, and the user can reach it from the sidebar by hand.
 *
 * @param sessionId - the session the manager should show.
 */
export function openBrainManager(sessionId: string): void {
  try {
    const ctx = getClientContext()
    const sidebar = serviceOf<{
      openTab: (kind: string, options?: { params?: unknown }) => void
    }>(ctx, 'sidebarRight')
    sidebar?.openTab(TAB_KIND, { params: { sessionId } })
  } catch {
    // The sidebar is not reachable in this build.
  }
}
