# 发布清单

把 `dsh-agent-brain` 发到 npm，并让它出现在 DSH 的两个市场里。

## 一、本地构建与测试

在插件目录里：

```bash
cd /home/watery/app/brain
npm install
npm run typecheck     # tsc --noEmit
npm run build         # 产物：lib/index.js + client/client.js
npm run watch         # 宿主半边和浏览器半边都热重建
```

产物：

| 产物 | 说明 |
| --- | --- |
| `lib/index.js` | 宿主半边，ESM，DSH 的插件加载器直接 import |
| `client/client.js` | 浏览器半边，CommonJS，GUI 的 client-module loader 装载 |

装进 profile 实测（两条路都行）：

```bash
dsh plugin --profile web add /home/watery/app/brain
```

或在 DSH 的插件管理里装本地包（等价于上一步）：

```
plugin_manager install_bundle  target=dsh-agent-brain@link:/home/watery/app/brain
```

装完**重启 `dsh web`**。改到 `client/client.js` 需要重建 Web 资源并刷新页面；
改到 `lib/index.js` 需要重启 `dsh web`。

仓库里已经带了三个自检脚本：

| 脚本 | 检查什么 |
| --- | --- |
| `node scripts/verify-client.cjs` | 无头浏览器里检查右栏标签、输入栏药丸、标题栏按钮三处入口是否注册（需要 `DSH_TOKEN`） |
| `node scripts/verify-panel.cjs` | 点开输入栏那一行的入口，截下右栏面板 |
| `python3 scripts/check-inject.py <log.zst>` | 在压缩过的会话日志里找注入块，打印最后一段 |

## 二、GitHub 仓库

仓库地址要建在 `crazy3water/dsh-agent-brain`，`main` 分支推上去。

**一条命令走完全程**（建仓 → 打 topic → 推 main → 建 fork 分支 → 开策展 PR）：

```bash
cd /home/watery/app/brain
GITHUB_TOKEN=<带 repo + pull_request 权限的 token> node scripts/publish-github.mjs
```

先看它要干什么而不动网络：

```bash
node scripts/publish-github.mjs --dry-run
```

想先发 npm、marketplace PR 之后再开：加 `--skip-pr`。

手工等价步骤：

```bash
cd /home/watery/app/brain
git remote -v                       # 确认 remote 指向新仓库
git push -u origin main
```

`package.json` 里这几处已经改好了：

| 字段 | 现在是 |
| --- | --- |
| `name` | `dsh-agent-brain`（npm 包名） |
| `repository.url` | `git+https://github.com/crazy3water/dsh-agent-brain.git` |
| `bugs.url` | `https://github.com/crazy3water/dsh-agent-brain/issues` |
| `homepage` | `https://github.com/crazy3water/dsh-agent-brain#readme` |

还要做的两件事：

1. **加 topic**：GitHub 仓库页 → Settings → Topics → 加 `dsh-plugin`。
   策展清单要求仓库带这个 topic。`scripts/publish-github.mjs` 会用 API 顺手打上。
2. **图标**：`assets/icon-180.png` 必须存在并提交——市场卡片只收位图，SVG 不收
   （见第五节）。

仓库年龄满 1 天之前策展清单的 CI 会拦一道，那是快照，过期自动重跑
（`regate.yml` 每 6 小时重判一次，不用重开 PR）。

## 三、npm

这台机器上 `~/.npmrc` 的默认 registry 被改成了 npmmirror，而 npmmirror **不认
npmjs.org 的 token**。所以发布必须显式指回官方源，两样都要齐：

- 命令行带 `--registry=https://registry.npmjs.org/`；
- `~/.npmrc` 里有有效的 `//registry.npmjs.org/:_authToken=`。

另外默认的 `~/.npm` 缓存目录在这台机器上是只读的，`npm_config_cache` 要指到一个
可写的目录。

```bash
cd /home/watery/app/brain
npm_config_cache=/tmp/npm-cache npm publish --dry-run --registry=https://registry.npmjs.org/   # 先看一眼要发出去的文件
npm_config_cache=/tmp/npm-cache npm publish --registry=https://registry.npmjs.org/
```

`--dry-run` 的输出里确认这些在包里：`lib/`、`client/`、`assets/`、`docs/`、
`README.md`、`LICENSE`、`cordis.patch.yml`。没有 `node_modules`、没有 `src/`。

**发完先验产物再提 PR**，因为维护者会拿 registry 对照条目：

```bash
npm view dsh-agent-brain dist-tags.latest dist.tarball --registry=https://registry.npmjs.org/
curl -sI "$(npm view dsh-agent-brain dist.tarball --registry=https://registry.npmjs.org/)" | head -1
```

判据是产物：`dist-tags.latest` 等于你的版本 **且** tarball 能下载。新包名第一次
publish 之后不会立刻可安装，npm 需要几分钟同步，这是正常现象。

换自己的账号时先 `npm login --registry=https://registry.npmjs.org/`。

### 账号开了 2FA 怎么办（E403）

npm 现在有两条发布通道，**先看你的账号是哪一种情况**。

| 令牌 | 来源 | 能不能直接 publish |
| --- | --- | --- |
| 网页登录会话令牌 | `npm login` 写进 `~/.npmrc` 的那个（`npm_xxx`） | ❌ 一律 `E403` |
| granular 令牌（没勾 bypass 2FA） | npmjs.com → Access Tokens → Generate | ❌ `E403` |
| Automation 令牌 / 勾了 bypass 2FA 的 granular 令牌 | 同上，选对类型 | ✅ |

报错原文：

```
npm error code E403
403 Forbidden - PUT https://registry.npmjs.org/<包名>
Two-factor authentication or granular access token with bypass 2fa enabled is required to publish packages.
```

npm 的规则是：**发布到 npm，要么账号本身开了 2FA，要么用一枚勾了 bypass 2FA 的
granular 令牌**，二选一。这两条路都指向同一个前提——账号 watery3 需要自己去
npmjs.com 打开 2FA。

#### 路线 A（推荐）：开账号 2FA + staged publishing

npm 官方的 staged publishing 正是为「不能豁免 2FA 的令牌」设计的：先把版本
**stage** 起来（这一步不需要 2FA），再在网页上用 2FA 挑战把它 **approve** 掉。

**第一步：开账号 2FA**（只需一次）

npmjs.com → 右上头像 → Account Settings → 两步验证 → Enable 2FA → 用验证器
App 扫码 → 把生成的 `otpauth://` 恢复码存好。

**第二步：stage**

staged publishing 需要 npm ≥ 11.15.0（`stage` 子命令）。默认的 npm 11 没有，
用 `npx npm@12` 即可：

```bash
cd /home/watery/app/brain
export npm_config_cache=/home/watery/app/brain/tmp/npm-cache   # 默认 ~/.npm 只读
npx -y npm@12 stage publish --registry=https://registry.npmjs.org/
```

它会打印一行 `+ dsh-agent-brain@0.1.1 (staged with id <stage-id>)`——
**把这个 stage-id 记下来**，approve 时要用。

> stage 会先在 npm 上占一个坑位：同名包会立刻出现 `0.0.0-stage` 占位版本，
> 它是公开可见的，approve 之后真版本才替换掉它。这一步不需要 2FA。

**第三步：approve**（二选一）

- **网页**：npmjs.com → 你的包 `dsh-agent-brain` → **Staged Packages** 标签页 →
  找到 `0.1.1` → Approve → 按提示过 2FA。
- **命令行**：拿验证器 App 里当下的 6 位码

  ```bash
  npx -y npm@12 stage approve <stage-id> --otp=<6位码> --registry=https://registry.npmjs.org/
  ```

**关于 6 位码**：它是 30 秒就过期的 TOTP，脚本里没法自动化，需要你现填。
CLI 那条路在**账号没开 2FA** 时会一律 404（`staged version "..." not found`），
连随机 GUID 都返回同样的错——这不是令牌权限问题，是账号没开 2FA 时 npm 直接
不提供 approve 通道。所以先把 2FA 打开。

#### 路线 B：换一枚豁免 2FA 的令牌

```bash
# npmjs.com → Access Tokens → Generate New Token
#   Type 选 Automation；若只给 Granular，就勾上 "Bypass 2FA"
#   Scope 选 package → publish
printf '%s' 'npm_你的令牌' > tmp/npm_token   # tmp/ 在 .gitignore 里
chmod 600 tmp/npm_token
NPM_TOKEN_FILE=tmp/npm_token ./scripts/publish-npm.sh
```

`scripts/publish-npm.sh` 会把令牌写进一个临时的 npmrc 再发布，令牌不会出现在
进程参数里，脚本退出时临时文件自动删除。令牌来源优先用环境变量 `NPM_TOKEN`，
其次读 `~/.dsh/npm_token`（可用 `NPM_TOKEN_FILE` 改路径；`~/.dsh` 在某些机器上
是只读的，就用工作区里的 `tmp/npm_token`）。发完记得去 npmjs.com 撤销这枚令牌。

> **注意这条路的保质期**：npm 公告过，bypass-2FA 令牌会逐步失去直接发版的
> 能力（2027 年 1 月起收紧），它现在能用，但不是长久之计。路线 A 才是正解。

**发布前先验令牌**：`scripts/publish-npm.sh` 会自动调
`scripts/check-npm-token.mjs`，读出令牌的 `bypass_2fa`、权限和有效期，不通过就
中止。也可以单独跑：

```bash
node scripts/check-npm-token.mjs "$(cat tmp/npm_token)"
```

退出码：`0` 能发、`2` 令牌无效、`4` 豁免不了 2FA。

> **路由到另一条路也是死路**：这条路能 stage（不需要 2FA），但 approve 依然
> 需要账号级 2FA。账号没开 2FA 时，CLI approve 与网页 Approve 都走不通。

> **复制粘贴会把 `O` 变成 `0`。** npm 令牌的字母数字混排，页面上看着是 `O`，
> 复制到别处就可能变成 `0`（`I`/`l`/`1` 同理）。肉眼完全看不出来，但注册表会
> 判你 401。**所以永远用上面的校验脚本确认一次再发**，别靠 publish 的报错来
> 猜。

查账号里现有令牌的类型：

```bash
npm token list --registry=https://registry.npmjs.org/
curl -s -H "Authorization: Bearer $TOKEN" https://registry.npmjs.org/-/npm/v1/tokens \
  | python3 -c "import sys,json;[print(o['token'],'bypass_2fa=',o.get('bypass_2fa'),'expiry=',o.get('expiry')) for o in json.load(sys.stdin)['objects']]"
```

`bypass_2fa` 为 `true` 的那枚才能发版；注意它也可能有 `expiry` 过期时间。

### 离线内网（不用 npm）

```bash
npm pack                       # → dsh-agent-brain-0.1.1.tgz
# 把这个文件带进内网
dsh plugin --profile web add ./dsh-agent-brain-0.1.1.tgz
```

插件零运行时依赖——宿主那半边只 import Node 内置模块，浏览器那半边的 React 由
harness 自己提供——所以离线装得上。

## 四、进入两个市场（一个 PR）

`awesome-dsh-plugin/awesome-dsh-plugin` 既是 dshmarket 可视化市场的策展清单，
也是 npm 包 `dsh-plugin-catalog` 的发布源（DSH 内置的 Discover 索引读它）。
**所以一个 PR 同时进两个渠道**：既上 <https://awesome-dsh-plugin.com/> 的可视化
市场，也进 DSH 客户端的 Discover 索引。

投稿就是**一个文件**：`data/plugins/crazy3water__dsh-agent-brain.yml`。
本仓库已经备好了模板与正文：

| 文件 | 用途 |
| --- | --- |
| `docs/awesome-entry.yml` | 条目模板，逐字复制成上面那个文件名 |
| `docs/awesome-pr-body.md` | PR 标题、正文与提交前的 checklist |
| `docs/market-entry.json` | DSH 内置 Discover 索引的条目格式（format 1），不是投稿文件 |

流程：

1. 在浏览器里 fork：`github.com/awesome-dsh-plugin/awesome-dsh-plugin` →
   你的 `github.com/crazy3water/awesome-dsh-plugin`。
2. 从 `main` 切一个分支，**只**新增一个文件
   `data/plugins/crazy3water__dsh-agent-brain.yml`，内容照抄
   `docs/awesome-entry.yml`。
3. 开 PR：标题 `Add crazy3water/dsh-agent-brain`，正文照抄
   `docs/awesome-pr-body.md` 里的 markdown 块。

提交前自己核对一遍：

```bash
curl -sI https://raw.githubusercontent.com/crazy3water/dsh-agent-brain/main/assets/icon-180.png | head -1
npm view dsh-agent-brain dist-tags.latest --registry=https://registry.npmjs.org/
```

## 五、排错

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| npm 报包名已被占用 | `dsh-agent-brain` 在 npm 上已经有人用了 | 先查 `npm view dsh-agent-brain versions --registry=https://registry.npmjs.org/`；确实被占了就换个名字，并同步改 `package.json`、市场条目和本清单里的文件名 |
| `E401 Unable to authenticate` | 走的是默认的 npmmirror 源，它不认 npmjs.org 的 token | 命令行显式带 `--registry=https://registry.npmjs.org/`，并确认 `~/.npmrc` 里有有效的 `//registry.npmjs.org/:_authToken=` |
| publish 报缓存目录不可写 | 默认 `~/.npm` 缓存只读 | `npm_config_cache=/tmp/npm-cache npm publish ...` |
| publish 报 `E403 ... bypass 2fa enabled is required` | 账号开了 2FA，而当前令牌是网页登录会话令牌或没勾 bypass 2FA 的 granular 令牌 | 见第三节「账号开了 2FA 怎么办」：开账号 2FA 后走 staged publishing，或换一枚 Automation / bypass-2fa 令牌 |
| `stage publish` 成功但 `stage approve` 报 404 `staged version "..." not found` | 账号没开 2FA 时 npm 不开放 approve 通道（对随机 GUID 也返回同样的错） | 先去 npmjs.com 给账号打开 2FA，再网页 Approve 或 `--otp` |
| publish 报 `409 Conflict - Cannot publish over previously staged version "0.1.0"` | 之前 stage 的版本还占着坑位，而 approve/reject 两条路都要账号级 2FA，账号没开时这两条路全是 404，连 `DELETE /-/stage/<id>` 也删不掉 | 把版本号往上抬一位（`0.1.1`）重新 publish；那个占位版本留着无害，npm 会自己清理 |
| publish 成功但立刻装不上 | 新包名需要几分钟同步 | 等几分钟再看 `npm view ... dist.tarball` |
| 策展清单 CI 说仓库太新 | 仓库年龄门禁是快照，满 1 天才过 | 过期后它自己重跑；也可以往清单分支推一个空提交立刻触发重算 |
| 市场卡片没有图标 / CI 说图标不可用 | 市场只收**位图**，SVG 不行 | 仓库里必须有 `assets/icon-180.png`（PNG），并且 raw 链接能取到 |
| 策展清单拒绝条目文件 | YAML 标量里含 `": "` 会被解析成映射 | 描述字段保持单引号包裹，抄 `docs/awesome-entry.yml` 的原文 |

## 六、当前状态

| 事项 | 状态 |
| --- | --- |
| 本地构建 | ✅ `npm run typecheck` + `npm run build` 可跑，产出 `lib/index.js` 与 `client/client.js` |
| 测试 | ✅ `npm test` 230/230 通过 |
| 打包 | ✅ `npm pack --dry-run` 通过，27 个文件 / 753.1 kB |
| 策展条目 | ✅ `docs/awesome-entry.yml` 已用上游自己的 `validateEntries()` 校验通过，文件名 `crazy3water__dsh-agent-brain.yml` 也对得上 `slugFor()` |
| GitHub 仓库 | ✅ `crazy3water/dsh-agent-brain` 已建（公开、非 fork、MIT），四个 raw 资源链接都返回 200，topic `dsh-plugin` 已打 |
| 仓库年龄门禁 | ✅ 仓库创建于 2026-12-21T05:57:12Z，已满 1 天，闸门自动放行（PR 的 Submission gate 是 success） |
| npm 包 | ✅ **已发布**：`0.2.0` 已 publish 到 npmjs（2026-12-28T13:15:34Z），`dist-tags.latest` 指向它，包内带 `lib/index.js` 与 `repository` 回指本仓库。（历史：`0.1.0` 曾 stage 进队列但账号未开 2FA，approve/reject 都走不通，只能抬版本号绕过那个占位，见第五节） |
| 图标 | ✅ `assets/icon-180.png`、`assets/icon-512.png`、`assets/logo.svg` 都在仓库里，raw 链接 200 |
| 市场截图 | ✅ `assets/screenshot-panel.png`（配 `screenshots.json`） |
| 策展清单 PR | ✅ PR #25194 已由策展人 fkysly 于 2026-12-25T16:36:10Z 合入（`merged=true`），他撤掉了 `held: author` 并留言确认已核验 `dsh-agent-brain@0.1.1` 的 `lib/index.js` 与 `repository`（标题与正文当时仍是坏的，但不影响合入） |
| 上游收录 | ✅ 已收录：上游 `main` 上的 `data/plugins/crazy3water__dsh-agent-brain.yml` 返回 200，`dsh-plugin-catalog` 的 index.json 里已有 `dsh-agent-brain`（source npm、`engines.dsh >= 0.2.2-rc.1`），站点页 `https://awesome-dsh-plugin.com/p/crazy3water/dsh-agent-brain/` 也是 200。**版本列表由 catalog 自己去 npm 读**，所以发完 npm 即刻可安装；catalog 重建后 `versions` 会从 `0.1.1` 变成 `0.2.0`（条目本身没有版本字段，不需要再开一个 PR） |

`docs/market-entry.json` 里的 `publishTimestamp` 是真实发布时间：`0.2.0` 记
`1798463734`（= 2026-12-28T13:15:34Z），`0.1.1` 记 `1798199392`
（= 2026-12-25T11:49:52Z）。两者都取自 npm 注册表的 `time` 字段。
