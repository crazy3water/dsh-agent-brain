/**
 * Client-half verification for the dsh-agent-brain plugin.
 *
 * Opens the Web GUI in a headless browser, lets the client bundle boot, and
 * checks the three client entry points:
 *   - the right-sidebar tab type "dsh-agent-brain";
 *   - the composer dock entry;
 *   - the session header utility button.
 *
 * Usage:
 *   DSH_TOKEN=<token> node scripts/verify-client.cjs
 */
const { chromium } = require('/home/watery/app/dsh/dev-plugins/dsh-prompt-brain/node_modules/playwright')

const TOKEN = process.env.DSH_TOKEN
const BASE = process.env.DSH_BASE ?? 'http://127.0.0.1:3080'
const CHROME =
  process.env.CHROME_PATH ??
  '/home/watery/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome'

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })

  const consoleErrors = []
  const pageErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error)))

  await page.goto(`${BASE}/?token=${TOKEN}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(9000)

  const report = await page.evaluate(() => {
    const boot = globalThis.__DSH_BOOT__
    const rows = (boot?.entries ?? []).map((e) => ({ id: e.id, url: e.url }))
    const text = document.body.innerText.slice(0, 4000)
    const buttons = Array.from(document.querySelectorAll('button')).map((b) =>
      (b.getAttribute('title') || b.getAttribute('aria-label') || b.innerText || '').trim(),
    )
    return {
      hasBoot: Boolean(boot),
      entries: rows,
      bodyText: text,
      buttons: buttons.filter(Boolean),
      brainClassHits: document.querySelectorAll('[class*="dsh-br-"]').length,
    }
  })

  console.log('=== boot entries ===')
  console.log(JSON.stringify(report.entries, null, 2))
  console.log('=== dsh-br class elements ===', report.brainClassHits)
  console.log('=== buttons (first 40) ===')
  console.log(JSON.stringify(report.buttons.slice(0, 40), null, 2))
  console.log('=== body text (first 1200) ===')
  console.log(report.bodyText.slice(0, 1200))
  console.log('=== console errors (first 20) ===')
  console.log(JSON.stringify(consoleErrors.slice(0, 20), null, 2))
  console.log('=== page errors (first 20) ===')
  console.log(JSON.stringify(pageErrors.slice(0, 20), null, 2))

  await page.screenshot({ path: '/tmp/brain-gui.png', fullPage: false })
  await browser.close()
}

main().catch((error) => {
  console.error('VERIFY FAILED:', error)
  process.exit(1)
})
