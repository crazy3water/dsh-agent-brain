/**
 * Client-side view of the host IPC bridge.
 *
 * Every call goes through the `/api/dsh-agent-brain/*` routes the host half
 * registers; the browser never touches the SQLite file or a brain directory.
 */
import { API_BASE } from '../shared/protocol'
import type {
  WireAuditEntry,
  WireBinding,
  WireBrain,
  WireBrainDetail,
  WireBrainExport,
  WireBrainImport,
  WireBrainScan,
  WireCard,
  WireDreamPlan,
  WireDreamResult,
  WireEnvelope,
  WireInjectionStatus,
} from '../shared/protocol'

/**
 * Ask the host to run one route.
 */
async function post<T>(route: string, body: unknown = {}): Promise<T> {
  const response = await fetch(`${API_BASE}/${route}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  // The host answers with JSON when it is up. When it is not — the plugin did
  // not load, the profile is still starting — it answers with plain text, and
  // that must read as a clear message instead of a JSON parse error.
  const text = await response.text()
  let envelope: WireEnvelope<T>
  try {
    envelope = JSON.parse(text) as WireEnvelope<T>
  } catch {
    throw new Error(
      `dsh-agent-brain: ${route} answered "${text.slice(0, 80)}" (HTTP ${response.status}). ` +
        'The host half may not be loaded.',
    )
  }
  if (!envelope.ok) {
    throw new Error(envelope.error?.message ?? `dsh-agent-brain: ${route} failed`)
  }
  return envelope.value as T
}

/** The host half's state. */
export async function hostState(): Promise<{
  enabled: boolean
  brains: number
  bindings: number
  audit: number
}> {
  return post('state')
}

/** Every brain in the library. */
export async function listBrains(): Promise<WireBrain[]> {
  const value = await post<{ brains: WireBrain[] }>('list-brains')
  return value.brains
}

/** One brain with its identity file. */
export async function getBrain(id: string): Promise<WireBrainDetail> {
  const value = await post<{ brain: WireBrainDetail }>('get-brain', { id })
  return value.brain
}

/** Create a brain. */
export async function createBrain(input: {
  name: string
  description?: string
}): Promise<WireBrain> {
  const value = await post<{ brain: WireBrain }>('create-brain', {
    name: input.name,
    description: input.description ?? '',
  })
  return value.brain
}

/** Rewrite a brain's identity file. */
export async function updateBrainFile(id: string, content: string): Promise<WireBrainDetail> {
  const value = await post<{ brain: WireBrainDetail }>('update-brain-file', {
    id,
    content,
  })
  return value.brain
}

/** Bind a session to a brain. The binding is immutable. */
export async function bindSession(sessionId: string, brainId: string): Promise<WireBinding> {
  const value = await post<{ binding: WireBinding }>('bind-session', {
    sessionId,
    brainId,
  })
  return value.binding
}

/** Remove the binding of one session. */
export async function unbindSession(sessionId: string): Promise<boolean> {
  const value = await post<{ removed: boolean }>('unbind-session', { sessionId })
  return value.removed
}

/** The brain bound to one session. */
export async function sessionBinding(sessionId: string): Promise<{
  binding: WireBinding | null
  brain: WireBrain | null
}> {
  return post('session-binding', { sessionId })
}

/** The audit trail. */
export async function listAudit(filter: {
  brainId?: string
  sessionId?: string
  limit?: number
} = {}): Promise<WireAuditEntry[]> {
  const value = await post<{ entries: WireAuditEntry[] }>('audit', filter)
  return value.entries
}

/**
 * Forward a client-side failure to the host log.
 *
 * The browser console is the only other place a render error shows up, and it
 * is not reachable from a server console; the host log is.
 */
export async function reportClientError(
  where: string,
  detail: string,
  level: 'info' | 'warn' = 'warn',
): Promise<void> {
  await post('client-log', { where, detail, level })
}

/** The proposals of one brain that are waiting for a human. */
export async function listProposals(brainId: string): Promise<WireCard[]> {
  const value = await post<{ proposals: WireCard[] }>('list-proposals', { brainId })
  return value.proposals
}

/** The approved memories of one brain. */
export async function listCards(brainId: string): Promise<WireCard[]> {
  const value = await post<{ cards: WireCard[] }>('list-cards', { brainId })
  return value.cards
}

/** Approve a proposal: it becomes a memory. */
export async function approveProposal(brainId: string, id: string): Promise<WireCard> {
  const value = await post<{ card: WireCard }>('approve-proposal', { brainId, id })
  return value.card
}

/** Reject a proposal, with the reason attached. */
export async function rejectProposal(
  brainId: string,
  id: string,
  reason: string,
): Promise<WireCard> {
  const value = await post<{ card: WireCard }>('reject-proposal', { brainId, id, reason })
  return value.card
}

/** The projection of one brain: the lines the model sees. */
export async function projection(brainId: string): Promise<string> {
  const value = await post<{ text: string }>('projection', { brainId })
  return value.text
}

/**
 * What every bound session is doing with its brain right now.
 *
 * The panel asks this instead of trusting the binding: a session can be bound
 * to a brain and still not be carrying it.
 */
export async function injectionStatus(): Promise<WireInjectionStatus[]> {
  const value = await post<{ sessions: WireInjectionStatus[] }>('injection-status')
  return value.sessions
}

/**
 * What one dream would change, without changing anything.
 *
 * The plan is shown first on purpose: a dream is a decision about what the
 * brain forgets, and a decision the user cannot see beforehand is a decision
 * the user cannot make.
 */
export async function dreamPlan(brainId: string): Promise<WireDreamPlan> {
  return post<WireDreamPlan>('dream-plan', { brainId })
}

/** Run one dream over a brain. */
export async function dream(brainId: string): Promise<WireDreamResult> {
  return post<WireDreamResult>('dream', { brainId })
}

/* -------------------------------------------------------------------- *
 * Moving a brain between machines.
 * -------------------------------------------------------------------- */

/**
 * What the disk holds that the library does not know yet.
 *
 * The answer is three parts: brains on disk that were never registered, brains
 * that are registered but whose directory is gone, and how many brains the
 * library lists in all.
 */
export async function scanBrains(): Promise<WireBrainScan> {
  return post<WireBrainScan>('scan-brains')
}

/**
 * Register the brains that are on disk but not in the library.
 *
 * This is the "I copied the brain folder over" button: the directory arrives
 * in full and only the row that tells the library about it is missing.
 */
export async function adoptBrains(): Promise<{
  registered: WireBrain[]
  missing: { id: string; name: string; root: string }[]
}> {
  return post('adopt-brains')
}

/**
 * Write one brain to a single archive, `.git` included.
 *
 * Without a path the host writes the archive next to the brains and says
 * where; with a path it writes exactly there.
 */
export async function exportBrain(id: string, path?: string): Promise<WireBrainExport> {
  return post<WireBrainExport>('export-brain', path ? { id, path } : { id })
}

/**
 * Restore a brain from an archive on this machine.
 *
 * The archive is given as a path: the user copied it here, and the host reads
 * it from the disk it runs on.
 */
export async function importBrain(input: {
  path: string
  id?: string
  overwrite?: boolean
}): Promise<WireBrainImport> {
  return post<WireBrainImport>('import-brain', {
    path: input.path,
    ...(input.id ? { id: input.id } : {}),
    ...(input.overwrite ? { overwrite: true } : {}),
  })
}
