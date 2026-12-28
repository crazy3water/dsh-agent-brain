/**
 * Where the plugin keeps its data.
 *
 * Two places, each with one owner:
 *
 * - the SQLite library lives under `$DSH_HOME/storages/brain/`, following the
 *   harness-wide convention that everything a plugin owns lives under
 *   `$DSH_HOME/storages/<plugin-name>/`;
 * - the brain *assets* live under `~/.agents/brain/<brain-id>/` (override with
 *   `$DSH_AGENTS_HOME`), because a brain is a portable thing: copying that one
 *   directory copies the brain, its history and its rules.
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Directory name used under `$DSH_HOME/storages`. */
export const STORAGE_DIR_NAME = 'brain'

/** Directory name used under the agents home. */
export const BRAINS_DIR_NAME = 'brain'

/** File name of the SQLite database inside the storage directory. */
export const DATABASE_FILE_NAME = 'brain.db'

/** Directory name of the exported ledger, inside the storage directory. */
export const LEDGER_DIR_NAME = 'ledger'

/**
 * Resolve the harness home directory.
 *
 * Precedence: an explicit override, then `$DSH_HOME`, then `~/.dsh`.
 * A blank `$DSH_HOME` counts as unset so it never resolves to the cwd.
 */
export function resolveDshHome(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = env.DSH_HOME
  const home =
    configured && configured.trim() !== ''
      ? configured
      : typeof fromEnv === 'string' && fromEnv.trim() !== ''
        ? fromEnv
        : join(homedir(), '.dsh')
  return resolve(home)
}

/**
 * Resolve the agents home directory.
 *
 * Precedence: an explicit override, then `$DSH_AGENTS_HOME`, then `~/.agents`.
 */
export function resolveAgentsHome(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = env.DSH_AGENTS_HOME
  const home =
    configured && configured.trim() !== ''
      ? configured
      : typeof fromEnv === 'string' && fromEnv.trim() !== ''
        ? fromEnv
        : join(homedir(), '.agents')
  return resolve(home)
}

/** Absolute path of the plugin's storage directory. */
export function storageDir(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(resolveDshHome(configured, env), 'storages', STORAGE_DIR_NAME)
}

/** Absolute path of the plugin's SQLite database. */
export function databasePath(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(storageDir(configured, env), DATABASE_FILE_NAME)
}

/** Absolute path of the directory that holds every brain. */
export function brainsRoot(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(resolveAgentsHome(configured, env), BRAINS_DIR_NAME)
}

/** Absolute path of one brain's asset directory. */
export function brainRoot(
  brainId: string,
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(brainsRoot(configured, env), brainId)
}

/**
 * Absolute path of the directory that holds the exported ledger files.
 *
 * The ledger lives in the database; this is where it is written out as one
 * file per month, next to the database it came from.
 */
export function ledgerDir(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(storageDir(configured, env), LEDGER_DIR_NAME)
}
