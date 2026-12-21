#!/usr/bin/env node
// 检查一枚 npm 令牌能不能用来发版。
//
// npm 对「账号开了 2FA」的情况有硬性要求：只有 Automation 类型、或勾了
// "Bypass 2FA" 的 granular 令牌，才能在 publish 时豁免两步验证。网页登录
// 产生的会话令牌一律会被注册表拒绝（E403）。这个脚本把令牌的属性读出来，
// 免得每次都是靠一次失败的 publish 去试。
//
// 用法：
//   node scripts/check-npm-token.mjs <token>
//   npm token list --registry=...   # 人工核对时的对照命令
//
// 退出码：
//   0 令牌有效，且带 publish 权限
//   2 令牌无效（401：已撤销、复制时带了换行、或写错了）
//   3 查询失败（网络/服务异常）
//   4 令牌有效，但豁免不了 2FA —— 发版会被 E403 拦下

const REGISTRY = process.env.NPM_REGISTRY || 'https://registry.npmjs.org/'
const token = (process.argv[2] || process.env.NPM_TOKEN || '').trim()

if (!token) {
  console.error('缺少令牌：node scripts/check-npm-token.mjs <token>')
  process.exit(2)
}

let res
try {
  res = await fetch(`${REGISTRY}-/npm/v1/tokens`, {
    headers: { Authorization: `Bearer ${token}` },
  })
} catch (err) {
  console.error(`查询失败：${err.message}`)
  process.exit(3)
}

if (res.status === 401) {
  console.error('令牌无效（HTTP 401）：可能已被撤销，或者复制时带上了换行/空格。')
  console.error('去 npmjs.com → Access Tokens 重新生成一枚。')
  process.exit(2)
}
if (!res.ok) {
  console.error(`查询失败：HTTP ${res.status}`)
  process.exit(3)
}

const { objects = [] } = await res.json()
// 注册表返回的令牌是打码的（npm_0M05…anhk），按前缀+后缀认领自己那一枚。
const head = token.slice(0, 8)
const tail = token.slice(-4)
const self =
  objects.find((o) => o.token?.startsWith(head) && o.token?.endsWith(tail)) || objects[0]

if (!self) {
  console.error('令牌列表里找不到它自己，账号下可能一个令牌都没有。')
  process.exit(3)
}

const perms = (self.permissions || []).map((p) => `${p.name}:${p.action}`).join(', ') || '（无）'
const expiry = self.expiry || '（永不过期）'
const revoked = self.revoked ? `已撤销于 ${self.revoked}` : '未撤销'

console.log(`令牌      ${self.token}`)
console.log(`名称      ${self.name}`)
console.log(`权限      ${perms}`)
console.log(`过期      ${expiry}（${revoked}）`)
console.log(`bypass_2fa ${self.bypass_2fa ? 'true' : 'false'}`)

const canWrite = (self.permissions || []).some(
  (p) => p.action === 'write' && (p.name === 'package' || p.name === '*'),
)
if (!canWrite) {
  console.error('这枚令牌没有 package 的写权限，发不了版。')
  process.exit(4)
}
if (!self.bypass_2fa) {
  console.error('这枚令牌豁免不了 2FA：账号开了两步验证时，publish 会被 E403 拦下。')
  console.error('去 npmjs.com → Access Tokens → Generate New Token：')
  console.error('  Type 选 Automation（若只给 Granular，就勾上 "Bypass 2FA"），Scope 选 package → publish。')
  process.exit(4)
}

console.log('✅ 这枚令牌可以发版。')
process.exit(0)
