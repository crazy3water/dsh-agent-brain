#!/usr/bin/env bash
# 发布到 npm 官方源。
#
# 为什么需要它：账号开了 2FA 时，npm 要求「Automation 类型令牌」或「勾了 bypass 2FA 的
# granular 令牌」才能发布；网页登录产生的会话令牌（npm login 写进 ~/.npmrc 的那个）
# 一律会撞上 E403。所以这里不直接用 ~/.npmrc，而是显式指定一个只含发布令牌的临时配置。
#
# 令牌来源（优先级）：
#   1) 环境变量 NPM_TOKEN
#   2) 文件 ~/.dsh/npm_token（或 NPM_TOKEN_FILE 指定）
#
# 用法：
#   npm_token=... ./scripts/publish-npm.sh            # 真正发布
#   ./scripts/publish-npm.sh --dry-run                # 只演练
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org/}"
TOKEN_FILE="${NPM_TOKEN_FILE:-$HOME/.dsh/npm_token}"

if [ -n "${NPM_TOKEN:-}" ]; then
  token="$NPM_TOKEN"
elif [ -r "$TOKEN_FILE" ]; then
  token="$(tr -d '[:space:]' < "$TOKEN_FILE")"
else
  echo "找不到 npm 令牌：请设置 NPM_TOKEN，或把令牌写进 $TOKEN_FILE" >&2
  exit 1
fi

if [ -z "$token" ]; then
  echo "npm 令牌是空的" >&2
  exit 1
fi

# 发布前先验令牌：账号开了 2FA 时，只有 Automation / bypass-2fa 的令牌能发版。
# 先验再发，免得白跑一趟 publish 再吃一个 E403。
echo "==> 校验令牌"
if ! node "$ROOT/scripts/check-npm-token.mjs" "$token"; then
  echo "令牌没通过发布前检查，已中止（什么也没发出去）" >&2
  exit 1
fi

# 临时 npmrc：只放这一个令牌，且用完即删，避免令牌出现在进程参数里。
tmp_rc="$(mktemp)"
chmod 600 "$tmp_rc"
trap 'rm -f "$tmp_rc"' EXIT
printf '//registry.npmjs.org/:_authToken=%s\n' "$token" >"$tmp_rc"

cd "$ROOT"
export npm_config_cache="${npm_config_cache:-/tmp/dsh-npm-cache}"

echo "==> 发布到 $REGISTRY （包名 $(node -p "require('./package.json').name")）"
exec npm publish --registry="$REGISTRY" --userconfig "$tmp_rc" "$@"
