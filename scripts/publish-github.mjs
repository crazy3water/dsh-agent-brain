#!/usr/bin/env node
// 把仓库推到 GitHub，并顺手把 dshmarket 的策展 PR 开好。
//
// 用法：
//   GITHUB_TOKEN=ghp_xxx node scripts/publish-github.mjs            # 全流程
//   GITHUB_TOKEN=ghp_xxx node scripts/publish-github.mjs --skip-pr   # 只做仓库
//   node scripts/publish-github.mjs --dry-run                        # 不联网，只打印计划
//
// 需要的 token 权限：repo（建仓、推分支）、workflow（可选）；给上游开 PR 需要
// pull_request。GitHub 的 fine-grained token 要勾上这两个仓库的读写权限。
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

const OWNER = 'crazy3water'
const REPO = 'dsh-agent-brain'
const UPSTREAM = 'awesome-dsh-plugin/awesome-dsh-plugin'
const FORK = `${OWNER}/awesome-dsh-plugin`
const BRANCH = 'add/dsh-agent-brain'
const ENTRY_PATH = `data/plugins/${OWNER}__${REPO}.yml`
const ENTRY_FILE = resolve(ROOT, 'docs/awesome-entry.yml')
const PR_TITLE = `Add ${OWNER}/${REPO}`
const PR_BODY_FILE = resolve(ROOT, 'docs/awesome-pr-body.md')

const DRY = process.argv.includes('--dry-run')
const SKIP_PR = process.argv.includes('--skip-pr')
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''

const log = (...args) => console.log('[publish-github]', ...args)
const die = (message) => {
  console.error('[publish-github] 失败：' + message)
  process.exit(1)
}

async function api(path, options = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dsh-agent-brain-publish',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })
  const text = await res.text()
  let json
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, ok: res.ok, json, text }
}

async function ensureRepo() {
  const existing = await api(`/repos/${OWNER}/${REPO}`)
  if (existing.ok) {
    log(`仓库已存在：https://github.com/${OWNER}/${REPO}`)
    return existing.json
  }
  if (existing.status !== 404) die(`查询仓库返回 ${existing.status}：${existing.text}`)
  log(`创建仓库 ${OWNER}/${REPO}（public，无自动初始化）…`)
  const created = await api('/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: REPO,
      description: 'A brain you own: agent identity as a file on your disk, injected into every session bound to it, unwritable by the model.',
      private: false,
      has_issues: true,
      has_wiki: false,
      has_projects: false,
      auto_init: false,
      license_template: 'mit',
    }),
  })
  if (!created.ok) die(`创建仓库失败（${created.status}）：${created.text}`)
  log('仓库已创建。')
  return created.json
}

async function setTopics() {
  const topics = ['dsh-plugin', 'ai', 'agent', 'memory', 'system-prompt']
  const res = await api(`/repos/${OWNER}/${REPO}`, {
    method: 'PATCH',
    body: JSON.stringify({ topics }),
  })
  if (!res.ok) die(`设置 topic 失败（${res.status}）：${res.text}`)
  log(`topic 已设置：${topics.join(', ')}`)
}

function pushMain() {
  const url = `git@github.com:${OWNER}/${REPO}.git`
  const current = execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim()
  if (current !== url) {
    if (current) {
      log(`把 origin 从 ${current} 改到 ${url}`)
      execFileSync('git', ['remote', 'set-url', 'origin', url], { cwd: ROOT })
    } else {
      log(`添加 origin ${url}`)
      execFileSync('git', ['remote', 'add', 'origin', url], { cwd: ROOT })
    }
  }
  const branch = execFileSync('git', ['branch', '--show-current'], { cwd: ROOT, encoding: 'utf8' }).trim()
  if (branch !== 'main') die(`当前分支是 ${branch}，请先切到 main 再跑这个脚本。`)
  log('推送 main 到 origin…')
  execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: ROOT, stdio: 'inherit' })
  log('推送完成。')
}

function extractPrBody() {
  if (!existsSync(PR_BODY_FILE)) return ''
  const raw = readFileSync(PR_BODY_FILE, 'utf8')
  const fenced = raw.match(/```markdown\n([\s\S]*?)```/)
  return (fenced ? fenced[1] : raw).trim()
}

async function openMarketplacePr() {
  if (!existsSync(ENTRY_FILE)) die(`找不到 ${ENTRY_FILE}`)
  const entry = readFileSync(ENTRY_FILE, 'utf8')
  const body = extractPrBody()

  const base = await api(`/repos/${FORK}/branches/main`)
  if (!base.ok) die(`读不到 fork 的 main 分支（${base.status}）：${base.text}`)
  const baseSha = base.json.commit.sha

  const ref = await api(`/repos/${FORK}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: baseSha }),
  })
  if (!ref.ok && ref.status !== 422) die(`建分支失败（${ref.status}）：${ref.text}`)

  const put = await api(`/repos/${FORK}/contents/${ENTRY_PATH}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `Add ${OWNER}/${REPO}`,
      content: Buffer.from(entry, 'utf8').toString('base64'),
      branch: BRANCH,
    }),
  })
  if (!put.ok && put.status !== 422) die(`写入条目文件失败（${put.status}）：${put.text}`)
  log('条目文件已写入 fork 的分支。')

  const pr = await api(`/repos/${UPSTREAM}/pulls`, {
    method: 'POST',
    body: JSON.stringify({
      title: PR_TITLE,
      body,
      head: `${OWNER}:${BRANCH}`,
      base: 'main',
    }),
  })
  if (pr.status === 422) {
    log('这个 PR 之前已经开过了，跳过。')
    return
  }
  if (!pr.ok) die(`开 PR 失败（${pr.status}）：${pr.text}`)
  log(`PR 已创建：${pr.json.html_url}`)
}

async function main() {
  if (DRY) {
    log('--dry-run：不做任何网络调用，计划如下')
    log(`1. 建/确认仓库 ${OWNER}/${REPO}（public，MIT，topics: dsh-plugin, ai, agent, memory）`)
    log(`2. git push -u origin main（SSH：git@github.com:${OWNER}/${REPO}.git）`)
    if (!SKIP_PR) {
      log(`3. 在 ${FORK} 建分支 ${BRANCH}，写入 ${ENTRY_PATH}`)
      log(`4. 向 ${UPSTREAM} 开 PR：${PR_TITLE}`)
    }
    log('需要的环境变量：GITHUB_TOKEN（repo + pull_request 权限）')
    return
  }
  if (!TOKEN) die('缺少 GITHUB_TOKEN。建一个带 repo / pull_request 权限的 token 再跑。')
  await ensureRepo()
  await setTopics()
  pushMain()
  if (!SKIP_PR) await openMarketplacePr()
  log('全部完成。')
}

await main()
