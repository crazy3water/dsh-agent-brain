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

### 离线内网（不用 npm）

```bash
npm pack                       # → dsh-agent-brain-0.1.0.tgz
# 把这个文件带进内网
dsh plugin --profile web add ./dsh-agent-brain-0.1.0.tgz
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
| publish 成功但立刻装不上 | 新包名需要几分钟同步 | 等几分钟再看 `npm view ... dist.tarball` |
| 策展清单 CI 说仓库太新 | 仓库年龄门禁是快照，满 1 天才过 | 过期后它自己重跑；也可以往清单分支推一个空提交立刻触发重算 |
| 市场卡片没有图标 / CI 说图标不可用 | 市场只收**位图**，SVG 不行 | 仓库里必须有 `assets/icon-180.png`（PNG），并且 raw 链接能取到 |
| 策展清单拒绝条目文件 | YAML 标量里含 `": "` 会被解析成映射 | 描述字段保持单引号包裹，抄 `docs/awesome-entry.yml` 的原文 |

## 六、当前状态

| 事项 | 状态 |
| --- | --- |
| 本地构建 | ✅ `npm run typecheck` + `npm run build` 可跑，产出 `lib/index.js` 与 `client/client.js` |
| 测试 | ✅ `npm test` 37/37 通过（含发布脚本的 dry-run 用例） |
| 打包 | ✅ `npm pack --dry-run` 通过，26 个文件 / 555 kB |
| 策展条目 | ✅ `docs/awesome-entry.yml` 已用上游自己的 `validateEntries()` 校验通过，文件名 `crazy3water__dsh-agent-brain.yml` 也对得上 `slugFor()` |
| npm 包 | ⬜ 未发布（`dsh-agent-brain` 这个名字在 npm 上仍可用；本机 token 对官方源 401，需要换发） |
| GitHub 仓库 | ⬜ 待创建 `crazy3water/dsh-agent-brain` 并推送 `main`（`scripts/publish-github.mjs` 已就绪，只差 token） |
| 图标 | ✅ `assets/icon-180.png`、`assets/icon-512.png`、`assets/logo.svg` 都在仓库里 |
| 市场截图 | ✅ `assets/screenshot-panel.png`（配 `screenshots.json`） |
| 仓库 topic | ⬜ 脚本会用 API 打 `dsh-plugin` 等 topic |
| 策展清单 PR | ⬜ 脚本会在 fork 里建分支并开 PR（一个文件） |

`docs/market-entry.json` 里的 `publishTimestamp` 现在写的是占位值 `1796836539`，
等真实发布之后再替换成真实的发布时间。
