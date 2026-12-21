import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = resolve(ROOT, 'scripts/publish-github.mjs')

function run(args, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_TOKEN: '', GH_TOKEN: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return {
      code: error.status ?? 1,
      stdout: error.stdout?.toString() ?? '',
      stderr: error.stderr?.toString() ?? '',
    }
  }
}

test('--dry-run 打印计划且不联网', () => {
  const result = run(['--dry-run'])
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /crazy3water\/dsh-agent-brain/)
  assert.match(result.stdout, /data\/plugins\/crazy3water__dsh-agent-brain\.yml/)
  assert.match(result.stdout, /GITHUB_TOKEN/)
})

test('没有 token 时立刻失败并说明原因', () => {
  const result = run([])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /GITHUB_TOKEN/)
})

test('发布脚本引用的投稿文件都在仓库里', () => {
  const source = readFileSync(SCRIPT, 'utf8')
  const referenced = [...source.matchAll(/resolve\(ROOT, '([^']+)'\)/g)].map((m) => m[1])
  assert.ok(referenced.length >= 2, '脚本应该引用投稿文件与 PR 正文')
  for (const rel of referenced) {
    assert.ok(existsSync(resolve(ROOT, rel)), `${rel} 不存在`)
  }
})

test('PR 正文里的标题与脚本一致', () => {
  const source = readFileSync(SCRIPT, 'utf8')
  assert.match(source, /const PR_TITLE =/)
  const body = readFileSync(resolve(ROOT, 'docs/awesome-pr-body.md'), 'utf8')
  assert.ok(
    body.includes('Add crazy3water/dsh-agent-brain'),
    'PR 正文里应包含与脚本相同的标题',
  )
})
