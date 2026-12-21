/**
 * Locate a chromium binary for the screenshot scripts.
 *
 * Playwright's own download is not always present in this environment, so fall
 * back to any chromium that already lives in the shared playwright cache.
 */
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

/**
 * Find a chromium to drive.
 *
 * @returns the executable path, or `undefined` to let playwright pick.
 */
export async function findChromium() {
  try {
    const bundled = chromium.executablePath()
    if (bundled && existsSync(bundled)) return undefined
  } catch {
    // No bundled browser for this playwright version.
  }
  const cache = resolve(homedir(), '.cache/ms-playwright')
  if (!existsSync(cache)) return undefined
  for (const entry of await readdir(cache)) {
    const candidate = resolve(cache, entry, 'chrome-linux64/chrome')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}
