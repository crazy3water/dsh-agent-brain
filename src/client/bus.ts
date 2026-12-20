/**
 * A one-bit version counter shared by the panel and the dock.
 *
 * The panel mutates the library; the dock shows which brain the session has.
 * Without a signal the dock would keep showing the old brain until the
 * session changed, so a mutation bumps this counter and the dock re-reads.
 */

let version = 0

const listeners = new Set<() => void>()

/** Bump the version and tell everybody. */
export function bumpBrainVersion(): void {
  version += 1
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // A listener that throws must not stop the others.
    }
  }
}

/** Read the current version. */
export function getBrainVersion(): number {
  return version
}

/** Subscribe to version changes. */
export function subscribeBrainVersion(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
