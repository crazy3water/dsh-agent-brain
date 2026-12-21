/**
 * SQLite storage for the brain library.
 *
 * The database lives at `$DSH_HOME/storages/brain/brain.db` and is opened in
 * WAL mode so that the host half can keep writing while the client half reads
 * through the IPC bridge.
 *
 * `node:sqlite` ships with Node itself, so there is no native module to
 * compile and no ABI to keep in sync with the DSH runtime.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/** Current schema version. Bump this and append a migration below. */
export const SCHEMA_VERSION = 1

/** A single forward migration step. */
export interface Migration {
  readonly version: number
  readonly name: string
  readonly statements: readonly string[]
}

/**
 * Ordered migration list. Never edit an applied migration — append a new one.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial-schema',
    statements: [
      `CREATE TABLE IF NOT EXISTS brains (
         id          TEXT PRIMARY KEY,
         name        TEXT NOT NULL,
         description TEXT NOT NULL DEFAULT '',
         root        TEXT NOT NULL,
         created_at  INTEGER NOT NULL,
         updated_at  INTEGER NOT NULL
       )`,
      `CREATE TABLE IF NOT EXISTS session_bindings (
         session_id  TEXT PRIMARY KEY,
         brain_id    TEXT NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
         created_at  INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_bindings_brain ON session_bindings(brain_id)`,
      `CREATE TABLE IF NOT EXISTS audit (
         id          INTEGER PRIMARY KEY AUTOINCREMENT,
         kind        TEXT NOT NULL,
         brain_id    TEXT,
         session_id  TEXT,
         actor       TEXT NOT NULL DEFAULT 'user',
         detail      TEXT,
         created_at  INTEGER NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_audit_created ON audit(id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_session ON audit(session_id)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_brain ON audit(brain_id)`,
    ],
  },
]

/** Options accepted by {@link openDatabase}. */
export interface OpenDatabaseOptions {
  /** Absolute path of the SQLite file. */
  readonly path: string
  /** Optional logger for migration/IO warnings. */
  readonly logger?: { warn?: (message: string) => void }
}

/** A migrated, ready-to-use database handle. */
export interface Database {
  readonly db: DatabaseSync
  readonly path: string
  readonly version: number
  close(): void
}

/**
 * Open (creating if needed) the brain database and bring it up to
 * {@link SCHEMA_VERSION}.
 */
export function openDatabase(options: OpenDatabaseOptions): Database {
  const { path, logger } = options
  mkdirSync(dirname(path), { recursive: true })

  const db = new DatabaseSync(path)
  // WAL keeps readers (the IPC bridge) from blocking the writer (the tools).
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA foreign_keys = ON')
  // Wait instead of throwing SQLITE_BUSY when another writer holds the lock.
  // The wait is short on purpose: node:sqlite is fully synchronous, so a lock
  // wait blocks the host's event loop — and with it the Web GUI's connection.
  db.exec('PRAGMA busy_timeout = 1000')

  const version = migrate(db, logger)

  return {
    db,
    path,
    version,
    close(): void {
      try {
        db.close()
      } catch {
        // Closing an already-closed handle is not an error worth surfacing.
      }
    },
  }
}

/**
 * Apply pending migrations, returning the resulting schema version.
 */
export function migrate(
  db: DatabaseSync,
  logger?: { warn?: (message: string) => void },
): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER NOT NULL,
    applied_at INTEGER NOT NULL
  )`)

  const current = readSchemaVersion(db)
  if (current >= SCHEMA_VERSION) return current

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue
    try {
      db.exec('BEGIN')
      for (const statement of migration.statements) db.exec(statement)
      db.prepare(
        'INSERT INTO schema_version (version, applied_at) VALUES (?, ?)',
      ).run(migration.version, Date.now())
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // The transaction may already be gone.
      }
      logger?.warn?.(
        `[dsh-agent-brain] migration ${migration.version} (${migration.name}) failed: ${String(error)}`,
      )
      throw error
    }
  }

  return readSchemaVersion(db)
}

/**
 * Read the highest applied schema version (0 when the table is still empty).
 */
export function readSchemaVersion(db: DatabaseSync): number {
  const row = db
    .prepare('SELECT MAX(version) AS version FROM schema_version')
    .get() as { version?: number | null } | undefined
  return row?.version ?? 0
}
