/**
 * Data access for the brain library.
 *
 * The store is the only place that talks to SQLite. Everything above it works
 * with plain objects, so the rules ("one session has at most one brain", "a
 * brain is never silently rewritten") live here and not in the SQL.
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

/** One brain, as stored. */
export interface BrainRow {
  id: string
  name: string
  description: string
  root: string
  createdAt: number
  updatedAt: number
}

/** One session binding, as stored. */
export interface BindingRow {
  sessionId: string
  brainId: string
  createdAt: number
}

/** One audit record, as stored. */
export interface AuditRow {
  id: number
  kind: string
  brainId: string | null
  sessionId: string | null
  actor: string
  detail: string | null
  createdAt: number
}

/** What {@link BrainStore.createBrain} needs. */
export interface CreateBrainInput {
  id: string
  name: string
  description: string
  root: string
}

/** The filters {@link BrainStore.listAudit} accepts. */
export interface AuditFilter {
  brainId?: string
  sessionId?: string
  limit?: number
}

/**
 * The brain library.
 */
export class BrainStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Every brain, newest first. */
  listBrains(): BrainRow[] {
    const rows = this.db
      .prepare('SELECT * FROM brains ORDER BY created_at DESC')
      .all() as unknown as Array<Record<string, unknown>>
    return rows.map(rowToBrain)
  }

  /** One brain by id. */
  getBrain(id: string): BrainRow | undefined {
    const row = this.db.prepare('SELECT * FROM brains WHERE id = ?').get(id) as
      | unknown as Record<string, unknown>
      | undefined
    return row ? rowToBrain(row) : undefined
  }

  /** The brain whose asset directory contains the given absolute path. */
  findBrainByPath(path: string): BrainRow | undefined {
    const normalized = path.replace(/\/+$/, '')
    return this.listBrains().find((brain) => {
      const root = brain.root.replace(/\/+$/, '')
      return normalized === root || normalized.startsWith(`${root}/`)
    })
  }

  /** Insert a brain. */
  createBrain(input: CreateBrainInput): BrainRow {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO brains (id, name, description, root, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.name, input.description, input.root, now, now)
    return {
      id: input.id,
      name: input.name,
      description: input.description,
      root: input.root,
      createdAt: now,
      updatedAt: now,
    }
  }

  /** Patch a brain's metadata. */
  updateBrain(
    id: string,
    patch: { name?: string; description?: string },
  ): BrainRow | undefined {
    const brain = this.getBrain(id)
    if (!brain) return undefined
    const name = patch.name ?? brain.name
    const description = patch.description ?? brain.description
    this.db
      .prepare('UPDATE brains SET name = ?, description = ?, updated_at = ? WHERE id = ?')
      .run(name, description, Date.now(), id)
    return { ...brain, name, description, updatedAt: Date.now() }
  }

  /** Remove a brain and every binding that pointed at it. */
  deleteBrain(id: string): boolean {
    const info = this.db.prepare('DELETE FROM brains WHERE id = ?').run(id)
    return Number(info.changes) > 0
  }

  /** The binding of one session. */
  getBinding(sessionId: string): BindingRow | undefined {
    const row = this.db
      .prepare('SELECT * FROM session_bindings WHERE session_id = ?')
      .get(sessionId) as unknown as Record<string, unknown> | undefined
    return row ? rowToBinding(row) : undefined
  }

  /** Every binding of one brain. */
  listBindingsOfBrain(brainId: string): BindingRow[] {
    const rows = this.db
      .prepare('SELECT * FROM session_bindings WHERE brain_id = ? ORDER BY created_at DESC')
      .all(brainId) as unknown as Array<Record<string, unknown>>
    return rows.map(rowToBinding)
  }

  /**
   * Every binding, newest first.
   *
   * The panel needs the whole map — which session carries which brain — and
   * not one brain's share of it, so the listing is not filtered by brain.
   */
  listAllBindings(): BindingRow[] {
    const rows = this.db
      .prepare('SELECT * FROM session_bindings ORDER BY created_at DESC')
      .all() as unknown as Array<Record<string, unknown>>
    return rows.map(rowToBinding)
  }

  /** How many sessions are bound to a brain. */
  countBindings(brainId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM session_bindings WHERE brain_id = ?')
      .get(brainId) as unknown as { count?: number } | undefined
    return row?.count ?? 0
  }

  /**
   * Bind one session to one brain.
   *
   * A session carries at most one brain, and the binding is immutable: the
   * user decided that changing the brain means starting a new session, because
   * a session that changed its identity halfway through is a session with two
   * identities. Rebinding to the same brain is a no-op, not an error.
   */
  bindSession(sessionId: string, brainId: string): BindingRow {
    const existing = this.getBinding(sessionId)
    if (existing) {
      if (existing.brainId === brainId) return existing
      throw new Error(
        `Session ${sessionId} is already bound to brain ${existing.brainId}. Switching brains needs a new session.`,
      )
    }
    const now = Date.now()
    this.db
      .prepare(
        'INSERT INTO session_bindings (session_id, brain_id, created_at) VALUES (?, ?, ?)',
      )
      .run(sessionId, brainId, now)
    return { sessionId, brainId, createdAt: now }
  }

  /** Remove the binding of one session. */
  unbindSession(sessionId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM session_bindings WHERE session_id = ?')
      .run(sessionId)
    return Number(info.changes) > 0
  }

  /** Append one audit record. */
  appendAudit(entry: {
    kind: string
    brainId?: string | null
    sessionId?: string | null
    actor?: string
    detail?: string | null
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit (kind, brain_id, session_id, actor, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.kind,
        entry.brainId ?? null,
        entry.sessionId ?? null,
        entry.actor ?? 'user',
        entry.detail ?? null,
        Date.now(),
      )
  }

  /** The audit trail, newest first. */
  listAudit(filter: AuditFilter = {}): AuditRow[] {
    const limit = Math.max(1, Math.min(filter.limit ?? 50, 500))
    const rows = this.db
      .prepare(`SELECT * FROM audit ${this.auditWhere(filter)} ORDER BY id DESC LIMIT ?`)
      .all(...this.auditParams(filter), limit) as unknown as Array<Record<string, unknown>>
    return rows.map(rowToAudit)
  }

  /**
   * Every audit record that matches a filter, newest first.
   *
   * The list route is capped, because a panel that renders ten thousand rows
   * is a panel nobody can read. An export is the other matter: it has to
   * carry everything, or the file it writes is a partial record presented as
   * a whole one.
   */
  listAllAudit(filter: AuditFilter = {}): AuditRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM audit ${this.auditWhere(filter)} ORDER BY id DESC`)
      .all(...this.auditParams(filter)) as unknown as Array<Record<string, unknown>>
    return rows.map(rowToAudit)
  }

  /**
   * How many audit records match a filter, ignoring the limit.
   *
   * The trail only ever grows, so a list that shows the newest forty rows
   * without saying how many rows there are in total reads like "that is all
   * of it" — which is exactly the wrong thing to believe when the ledger is
   * the only record of what a brain did.
   */
  countAudit(filter: AuditFilter = {}): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM audit ${this.auditWhere(filter)}`)
      .get(...this.auditParams(filter)) as unknown as { count?: number } | undefined
    return row?.count ?? 0
  }

  /** The `WHERE` clause of an audit query. */
  private auditWhere(filter: AuditFilter): string {
    const clauses: string[] = []
    if (filter.brainId) clauses.push('brain_id = ?')
    if (filter.sessionId) clauses.push('session_id = ?')
    return clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  }

  /** The parameters of an audit query, in the order of {@link auditWhere}. */
  private auditParams(filter: AuditFilter): SQLInputValue[] {
    const params: SQLInputValue[] = []
    if (filter.brainId) params.push(filter.brainId)
    if (filter.sessionId) params.push(filter.sessionId)
    return params
  }

  /** Library counters. */
  stats(): { brains: number; bindings: number; audit: number } {
    const count = (sql: string): number => {
      const row = this.db.prepare(sql).get() as unknown as { count?: number } | undefined
      return row?.count ?? 0
    }
    return {
      brains: count('SELECT COUNT(*) AS count FROM brains'),
      bindings: count('SELECT COUNT(*) AS count FROM session_bindings'),
      audit: count('SELECT COUNT(*) AS count FROM audit'),
    }
  }
}

function rowToBrain(row: Record<string, unknown>): BrainRow {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    root: String(row.root),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function rowToBinding(row: Record<string, unknown>): BindingRow {
  return {
    sessionId: String(row.session_id),
    brainId: String(row.brain_id),
    createdAt: Number(row.created_at),
  }
}

function rowToAudit(row: Record<string, unknown>): AuditRow {
  return {
    id: Number(row.id),
    kind: String(row.kind),
    brainId: row.brain_id === null || row.brain_id === undefined ? null : String(row.brain_id),
    sessionId:
      row.session_id === null || row.session_id === undefined ? null : String(row.session_id),
    actor: String(row.actor ?? 'user'),
    detail: row.detail === null || row.detail === undefined ? null : String(row.detail),
    createdAt: Number(row.created_at),
  }
}
