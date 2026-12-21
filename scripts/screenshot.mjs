/**
 * Render the marketplace screenshot: the brain panel of a stock DSH install.
 *
 * The panel is drawn from the same words the plugin uses in `locale/en.json`,
 * so the screenshot stays honest about what the user sees.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { findChromium } from './lib/chromium.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const brainFile = `# Writing Assistant

## Identity / 身份

You are a writing assistant for a Chinese tech blog.
You write in the author's voice: short sentences, no hype.

## Rules / 必读

- Ask about the audience before the outline.
- Every draft ends with three questions the author should answer.

## Preferences / 偏好

- Simplified Chinese, unless the author asks for English.
- No exclamation marks.

## Taboos / 禁忌

- Never invent numbers, dates or sources.
- Never write "as an AI".`

const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 40px;
    background: #0f1012;
    color: #e6e6e6;
    font-family: "Inter", "PingFang SC", system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  .frame {
    display: flex;
    gap: 20px;
    align-items: flex-start;
  }
  .sidebar {
    width: 340px;
    flex: none;
    border: 1px solid #26282c;
    border-radius: 12px;
    background: #141517;
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    border-bottom: 1px solid #26282c;
  }
  .title { font-size: 14px; font-weight: 600; letter-spacing: 0.01em; }
  .health { font-size: 11px; color: #7f8891; }
  .body { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .toolbar { display: flex; gap: 8px; }
  .btn {
    font-size: 12px;
    padding: 5px 10px;
    border-radius: 6px;
    border: 1px solid #2f3338;
    color: #cfd4da;
    background: #191b1e;
  }
  .btn.primary { border-color: #3d6bff; color: #9db6ff; }
  .card {
    border: 1px solid #26282c;
    border-radius: 8px;
    background: #17181b;
    padding: 10px;
  }
  .card-title { font-size: 13px; font-weight: 600; margin-bottom: 4px; }
  .card-desc { font-size: 12px; color: #9aa1a9; margin-bottom: 8px; }
  .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .chip {
    font-size: 11px;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid #2c3137;
    color: #9aa1a9;
  }
  .chip.ok { border-color: #2f6b45; color: #7fd6a2; }
  .chip.here { border-color: #3d6bff; color: #9db6ff; }
  .path { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 11px; color: #6f7780; margin-top: 8px; }
  .editor-title { font-size: 12px; color: #cfd4da; margin: 4px 0 6px; }
  .editor {
    white-space: pre-wrap;
    word-break: break-word;
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 11px;
    line-height: 1.6;
    color: #c8cdd3;
    background: #101113;
    border: 1px solid #26282c;
    border-radius: 8px;
    padding: 12px;
    margin: 0;
  }
  .note { font-size: 11px; color: #6f7780; margin-top: 8px; }
  .prompt {
    flex: 1;
    border: 1px solid #26282c;
    border-radius: 12px;
    background: #141517;
    overflow: hidden;
  }
  .prompt-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    border-bottom: 1px solid #26282c;
    font-size: 13px;
    color: #cfd4da;
  }
  .prompt-badge {
    font-size: 11px;
    padding: 3px 9px;
    border-radius: 999px;
    border: 1px solid #2f6b45;
    color: #7fd6a2;
  }
  .prompt pre {
    margin: 0;
    padding: 16px 18px;
    font-family: "JetBrains Mono", ui-monospace, monospace;
    font-size: 11.5px;
    line-height: 1.65;
    white-space: pre-wrap;
    word-break: break-word;
    color: #c8cdd3;
  }
  .tag { color: #7fd6a2; }
  .muted { color: #6f7780; }
  .caption {
    font-size: 13px;
    color: #b9c0c8;
    line-height: 1.6;
    margin: 0;
  }
  .caption strong { color: #e6e6e6; font-weight: 600; }
</style>
</head>
<body>
  <div class="frame">
    <div class="sidebar">
      <div class="head">
        <span class="title">Brain</span>
        <span class="health">2 brains / Host online</span>
      </div>
      <div class="body">
        <div class="toolbar">
          <span class="btn primary">New brain</span>
          <span class="btn">Start a session with it</span>
        </div>
        <div class="card">
          <div class="card-title">Writing Assistant</div>
          <div class="card-desc">Chinese tech blog drafts in the author's voice.</div>
          <div class="row">
            <span class="chip ok">Committed</span>
            <span class="chip here">Current session</span>
            <span class="chip">Edit BRAIN.md</span>
          </div>
          <div class="path">~/.agents/brain/writing-assistant-a1b2c3/</div>
        </div>
        <div class="card">
          <div class="card-title">Research Desk</div>
          <div class="card-desc">Reads papers, never guesses at results.</div>
          <div class="row">
            <span class="chip ok">Committed</span>
            <span class="chip">Not bound</span>
          </div>
          <div class="path">~/.agents/brain/research-desk-d4e5f6/</div>
        </div>
        <div class="editor-title">Edit brain file</div>
        <pre class="editor">${brainFile}</pre>
        <div class="note">This is the brain's constitution. Saving is one git commit; changes take effect in the next session.</div>
      </div>
    </div>
    <div class="prompt">
      <div class="prompt-head">
        <span>What the session actually receives</span>
        <span class="prompt-badge">injected &middot; frozen</span>
      </div>
      <pre><span class="tag">&lt;brain-identity&gt;</span>
name: Writing Assistant
brain id: writing-assistant-a1b2c3
<span class="muted">--- BEGIN BRAIN ---</span>
${brainFile}
<span class="muted">--- END BRAIN ---</span>
<span class="tag">&lt;/brain-identity&gt;</span></pre>
      <div class="body">
        <p class="caption">
          <strong>dsh-agent-brain</strong> — an agent's identity is a file you own.
          It is forced into the system prompt of every session bound to it, and the
          model cannot rewrite it: the panel and the file belong to you.
        </p>
      </div>
    </div>
  </div>
</body>
</html>`

await mkdir(resolve(root, 'assets'), { recursive: true })
const htmlPath = resolve(root, 'assets', '.screenshot.html')
await writeFile(htmlPath, html, 'utf8')

const browser = await chromium.launch({ executablePath: await findChromium() })
const page = await browser.newPage({ viewport: { width: 1120, height: 760 }, deviceScaleFactor: 2 })
await page.goto(`file://${htmlPath}`)
await page.screenshot({ path: resolve(root, 'assets', 'screenshot-panel.png'), fullPage: true })
await browser.close()
await rm(htmlPath, { force: true })

await writeFile(
  resolve(root, 'screenshots.json'),
  `${JSON.stringify(['assets/screenshot-panel.png'], null, 2)}\n`,
  'utf8',
)

process.stdout.write('[dsh-agent-brain] wrote assets/screenshot-panel.png and screenshots.json\n')
