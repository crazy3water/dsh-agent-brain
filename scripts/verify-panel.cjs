/**
 * Interactive panel verification for the dsh-agent-brain plugin.
 *
 * Opens the Web GUI, clicks the dock's "管理" button (the brain manager entry),
 * and captures the right sidebar panel that opens.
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

  const errors = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))

  await page.goto(`${BASE}/?token=${TOKEN}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(8000)

  // What brain-related nodes exist before any click?
  const before = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[class*="dsh-br-"], [title="大脑"]')).map((el) => ({
      cls: typeof el.className === 'string' ? el.className : '',
      title: el.getAttribute('title') || '',
      text: (el.textContent || '').trim().slice(0, 40),
    })),
  )
  console.log('=== brain nodes before click ===')
  console.log(JSON.stringify(before, null, 2))

  // Click the dock's "管理" button.
  const manage = page.locator('.dsh-br-dock-button').first()
  if (await manage.count()) {
    await manage.click()
    await page.waitForTimeout(3000)
  } else {
    console.log('!! dock button not found')
  }

  const panel = await page.evaluate(() => {
    const root = document.querySelector('[class*="dsh-br-root"]')
    const sidebar = document.querySelector('[class*="sidebar-right"], aside, [class*="dsh-sidebar"]')
    return {
      panelText: root ? (root.innerText || '').slice(0, 2000) : null,
      sidebarText: sidebar ? (sidebar.innerText || '').slice(0, 1500) : null,
      brainNodes: document.querySelectorAll('[class*="dsh-br-"]').length,
      brainTexts: Array.from(document.querySelectorAll('[class*="dsh-br-"]'))
        .map((el) => (el.textContent || '').trim().slice(0, 30))
        .filter(Boolean)
        .slice(0, 30),
    }
  })
  console.log('=== panel text ===')
  console.log(panel.panelText ?? 'NO PANEL ROOT')
  console.log('=== sidebar text ===')
  console.log(panel.sidebarText ?? 'NO SIDEBAR')
  console.log('=== brain nodes ===', panel.brainNodes, JSON.stringify(panel.brainTexts))
  console.log('=== errors ===')
  console.log(JSON.stringify(errors.slice(0, 10), null, 2))

  await page.screenshot({ path: '/home/watery/app/brain/tmp/brain-panel.png', fullPage: false })
  await browser.close()
}

main().catch((e) => {
  console.error('VERIFY FAILED:', e)
  process.exit(1)
})
