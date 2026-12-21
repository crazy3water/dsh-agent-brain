#!/usr/bin/env node
// Render assets/logo.svg into raster marketplace tiles.
//
// The awesome-dsh-plugin list only accepts bitmap icons (png/jpg/jpeg/webp);
// SVG is refused. This script rasterizes the repo's logo at the sizes the
// storefronts ask for. Run: node scripts/render-icon.mjs
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findChromium } from './lib/chromium.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sizes = [180, 512]

const svg = await readFile(resolve(root, 'assets/logo.svg'), 'utf8')
const browser = await chromium.launch({ executablePath: await findChromium() })
try {
  for (const size of sizes) {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${svg
        .replace(/width="\d+"/, `width="${size}"`)
        .replace(/height="\d+"/, `height="${size}"`)}</body></html>`,
    )
    const out = resolve(root, `assets/icon-${size}.png`)
    await page.screenshot({ path: out, omitBackground: true })
    await page.close()
    const bytes = (await readFile(out)).length
    console.log(`[dsh-agent-brain] wrote assets/icon-${size}.png (${bytes} bytes)`)
  }
} finally {
  await browser.close()
}
