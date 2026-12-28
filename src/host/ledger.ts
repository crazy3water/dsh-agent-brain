/**
 * The ledger, written out as files.
 *
 * The ledger itself is a table inside the plugin's SQLite database: rows are
 * appended, never rewritten, and the database file grows with them. That is
 * the right shape for a trail that must survive a restart, but it is the wrong
 * shape for a person who wants to read, archive or ship the record — a
 * database file is not something you can open in a text editor.
 *
 * So the ledger can also be written out as JSON Lines, one file per month.
 * The split is by UTC month, which is the same boundary every log shipper
 * uses and the one that keeps a file name sortable.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** One ledger record, as it is written out. */
export interface LedgerRecord {
  id: number
  kind: string
  brainId: string | null
  sessionId: string | null
  actor: string
  detail: string | null
  createdAt: number
}

/** What one export wrote. */
export interface LedgerExportResult {
  /** The directory the files were written to. */
  dir: string
  /** The files, by name. */
  files: string[]
  /** How many records were written. */
  entries: number
  /** How many bytes were written. */
  bytes: number
}

/**
 * The month a record belongs to, as `YYYY-MM`.
 *
 * The month is taken in UTC: the ledger is a machine record, and a record
 * that changed its file when the clock changed would be a record that cannot
 * be found again.
 */
export function ledgerMonth(createdAt: number): string {
  const date = new Date(createdAt)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

/**
 * Write the ledger out, one file per month.
 *
 * Every month gets its own file and every record is one JSON object on one
 * line, so a file can be appended to, split further, or read line by line
 * without a parser that has to understand the whole file first.
 *
 * @param options.dir - the directory to write into; it is created if missing.
 * @param options.entries - the records to write.
 * @returns what was written.
 */
export function exportLedger(options: {
  dir: string
  entries: readonly LedgerRecord[]
}): LedgerExportResult {
  const { dir, entries } = options
  mkdirSync(dir, { recursive: true })

  const byMonth = new Map<string, LedgerRecord[]>()
  for (const entry of entries) {
    const month = ledgerMonth(entry.createdAt)
    const bucket = byMonth.get(month)
    if (bucket) bucket.push(entry)
    else byMonth.set(month, [entry])
  }

  const files: string[] = []
  let bytes = 0
  // Sorted by month, so the files on disk read in the order they happened.
  for (const month of [...byMonth.keys()].sort()) {
    const name = `${month}.jsonl`
    const body = byMonth
      .get(month)!
      .map((entry) => JSON.stringify(entry))
      .join('\n')
    const file = join(dir, name)
    writeFileSync(file, `${body}\n`, 'utf8')
    files.push(name)
    bytes += Buffer.byteLength(`${body}\n`, 'utf8')
  }

  return { dir, files, entries: entries.length, bytes }
}
