import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'

const execFileAsync = promisify(execFile)
const ROOT = resolve(import.meta.dirname, '..')
const SCRIPT = resolve(ROOT, 'scripts/check-npm-token.mjs')

test('check-npm-token.mjs 存在', async () => {
  const info = await stat(SCRIPT)
  assert.ok(info.isFile())
})

test('没有令牌时报错退出', async () => {
  await assert.rejects(
    () => execFileAsync('node', [SCRIPT], { env: { ...process.env, NPM_TOKEN: '' } }),
    (err) => {
      assert.equal(err.code, 2)
      assert.match(err.stderr, /缺少令牌/)
      return true
    },
  )
})

test('检查逻辑覆盖 2FA 与权限两种失败', async () => {
  const body = await readFile(SCRIPT, 'utf8')
  assert.match(body, /bypass_2fa/, '要读 bypass_2fa')
  assert.match(body, /Automation/, '要给出 Automation 令牌的解法')
  assert.match(body, /package:write|action === 'write'/, '要检查 package 写权限')
  assert.match(body, /401/, '要能识别无效令牌')
})
