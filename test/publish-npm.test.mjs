import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'

const execFileAsync = promisify(execFile)
const ROOT = resolve(import.meta.dirname, '..')
const SCRIPT = resolve(ROOT, 'scripts/publish-npm.sh')

test('publish-npm.sh 存在且可执行', async () => {
  const info = await stat(SCRIPT)
  assert.ok(info.isFile(), 'scripts/publish-npm.sh 应该是文件')
  assert.ok(info.mode & 0o111, 'scripts/publish-npm.sh 应该可执行')
})

test('没有令牌时报错退出', async () => {
  await assert.rejects(
    () => execFileAsync('bash', [SCRIPT, '--dry-run'], {
      env: { ...process.env, NPM_TOKEN: '', NPM_TOKEN_FILE: '/nonexistent/npm_token' },
    }),
    (err) => {
      assert.equal(err.code, 1)
      assert.match(err.stderr, /找不到 npm 令牌/)
      return true
    },
  )
})

test('令牌走临时 npmrc，不出现在进程参数里', async () => {
  const body = await readFile(SCRIPT, 'utf8')
  assert.match(body, /--userconfig/, '应该用 --userconfig 指定临时 npmrc')
  assert.match(body, /_authToken=%s/, '临时 npmrc 里只写发布令牌')
  assert.match(body, /NPM_TOKEN_FILE/, '令牌文件路径可覆盖')
})
