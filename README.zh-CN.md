# dsh-agent-brain

给 DeepSeek Harness 装一颗**属于你的**大脑。

一个「大脑」是一个目录，里面写着这个智能体的身份、规矩、偏好和禁忌。它在你自己的磁盘上，由你维护，由 git 记录历史，然后被**强制注入**进每一个绑定了它的会话的 system prompt。

模型可以读它，但不能改它。

```text
~/.agents/brain/写作助手-n7mz0a/
  BRAIN.md      ← 身份与规矩。被注入进每一条消息。
  INDEX.md      ← 这颗大脑记得什么的索引。自动重建。
  memory/       ← 人批准过的记忆
  proposals/    ← 模型提议、等人裁决的记忆
  brain.json    ← 元数据，供插件索引
  .gitignore
  .git/         ← 这个大脑自己的历史
```

## 它解决什么问题

智能体默认是没有连续性的。每开一个新会话，它就是一张白纸——你花二十条消息讲清楚的前提，下一个会话全部作废。

现有做法要么是"把记忆塞进上下文"（塞不下、还会被冲掉），要么是"让模型自己总结"（总结本身在漂移，而且模型既是运动员又是裁判）。

dsh-agent-brain 换了个位置：**身份不该是模型推断出来的东西，它应该是一份文件。**

- 文件由人写，模型改不了 → 规矩不会被模型的"优化"改写；
- 文件在磁盘上，不是会话日志里 → 会话丢了、插件迁移了、换机器了，大脑还在；
- 每个大脑自带 git → 改了什么、什么时候改的、为什么改，都查得到。

## 四个设计约束

**1. 大脑是文件，不是数据库里的字符串。**
资产在 `~/.agents/brain/<id>/`，SQLite（`$DSH_HOME/storages/brain/brain.db`）只做索引：谁存在、谁绑给了哪个会话、发生过什么。拷贝一个目录就是拷贝一个大脑，连同它的历史。

**2. 注入是强制的，且字节稳定。**
会话一旦绑定大脑，`BRAIN.md` 在会话开始时读一次，冻结成 system prompt 的一个 section（`dsh-agent-brain:identity`）。不是靠提示词"记得注入"，是宿主直接写进 prompt。因为整个会话期间这段文本不变，前缀字节一致，服务商的 KV 缓存不会每轮失效。

大脑还会注册成一条 *required* 的运行时上下文（`dsh-agent-brain:brain`），而这一条是跟着文件走的：它每回合重画，所以会话进行中改的文件，不用挪动提示词的头，下个回合就能送到模型面前。persona 预设里勾了 `complete` 时会顶掉所有其他 prompt section，而 harness 不会为这件事发任何事件——所以插件改为盯会话自己的日志，一旦大脑不再到达，就往账本写一条 `inject.takeover`。见 [docs/architecture.md](docs/architecture.md#two-channels-and-the-watcher-that-notices-when-one-is-taken-away)。

**3. 模型不能改写自己的宪法。**
`write` / `edit` / `apply_patch` 三个工具在触碰大脑目录时会被 guard 拦下，并返回一句人话：*大脑资产由人维护，请把修改建议交给用户。* 拦截会进账本。

**4. 记忆在被批准之前只是提议。**
模型可以用 `propose_memory` *提议*一条记忆，但永远不能写入记忆。提议先躺在 `proposals/`，等你在面板里点头，才变成 `memory/` 里的记忆。模型也不能给自己作证：出处（会话、消息区间、时间戳）由宿主从会话自己的坐标里写进去。

> 已知边界：当前 guard 不覆盖 `bash`。能跑 shell 的模型仍可绕道写文件。这个缺口靠收窄沙箱来关，不是靠假装 guard 覆盖了它。

## 我们在哪

记忆分层这个形态不新。[Letta 的 MemFS](https://docs.letta.com/concepts/memfs) 与 [Hermes 的持久记忆](https://hermesagent.com/docs/user-guide/features/memory) 都是"前面一层有上限的常驻内容，后面挂一个大仓库"——而且两家都让智能体当自己记忆的主人。

dsh-agent-brain 保留被验证的形态，改三件事：

- **宪法归人。** 模型只能*提议*记住，人来批。上面两家都是智能体自己说了算。
- **大脑挂会话，不挂智能体。** 任意会话可绑任意脑，一台机器上可并存多个脑。
- **每条记忆带出处**——会话、消息区间、时间戳——能一路走回它来自的那句话。

完整论证、目标目录、入脑契约和路线图见 [docs/design.zh.md](docs/design.zh.md)。

## 安装

```bash
# 从 npm
dsh plugin --profile web add dsh-agent-brain

# 或从本地检出
dsh plugin --profile web add /path/to/dsh-agent-brain
```

装完重启 `dsh web`。

## 用法

- **右栏「大脑」标签页**：新建大脑、编辑 `BRAIN.md`、裁决模型提议的记忆、看注入账本。
  - 大脑卡片上只有**当前会话正绑定着**那颗大脑时，才出现「已绑定」和「解除当前会话绑定」；
    没绑定的卡片不摆这两个按钮——摆一个按不动的按钮只会让人白点一下。
  - 「会话」那一段列出每个带大脑的会话：**会话标题**（不是光一个 id）、点标题直达那个会话、
    以及一个「解绑」按钮。
  - 「账本」那一段写清楚**账本在哪**（`$DSH_HOME/storages/brain/brain.db`），并告诉你
    **按月拆分导出**到哪里（`$DSH_HOME/storages/brain/ledger/YYYY-MM.jsonl`）。
    面板只显示最近若干条，但旁边会写明「显示最近 N 条，共 M 条」——不假装屏幕上就是全部。
- **输入栏下方那一行**：一枚小药丸，显示当前会话绑着哪个大脑，点它进面板（和用量读数同一行、同一视觉语言）。
- **会话标题栏**：一个入口按钮，直达大脑管理。

新建大脑后，面板里点「用此大脑新建会话」，新会话就带着它了。

**换大脑要换会话。** 一个会话只能有一个大脑——中途换会让这一段对话同时有两个身份。面板里解除绑定后开新会话即可。

`BRAIN.md` 改完，**下一个回合**就进得去：提示词的头部保持冻结（provider 缓存的前缀不能动），新版本走运行时上下文——那一层每回合重画，内容变了就会作为最新的一道令追加进对话。保存即一次 git commit。

面板也会说这件事：大脑文件被动过的会话，注入那一行会标出改动的时间——因为提示词里还是会话开局时的那份，上下文里才是新的那份。

### 模型对记忆能做什么、不能做什么

| 模型 | 人 |
|---|---|
| `propose_memory`：写下提议 | 批准或丢弃，并可留下理由 |
| `recall_memory`：按 id 或关键词取回记忆 | 看得到有哪些记忆、它们从哪来 |

提示词里带的是记忆的**索引**——每条一行，最热的排在最前——模型再用 `recall_memory` 去取它需要的那条正文。被用过的记忆会变热，因此能活过下一轮遗忘。

### 搬家，以及一条记忆的来处

大脑就是一个目录。它知道的一切都在里面：身份文件、记忆卡片、索引，以及解释这些卡片怎么变成现在这样的 git 历史。所以它是能搬的——而能搬的东西会丢。

侧栏的管理器因此多了三个按钮，专门回答「搬过来以后怎么办」：

- **扫描本机**——大脑目录是 traveling 的那一份，而「有哪些大脑」的账本住在别处。手工拷过来的大脑以前只存在于磁盘上、哪儿都没登记，于是看不见、绑不上、用不了。扫描会报出「在磁盘上但没登记」的大脑，由你点头才登记；目录已经不在的，会被报成缺失，而不是悄悄消失。
- **导出**——一个 `.tar.gz`，装下整个大脑，连历史一起。拷到哪儿都行；另一台机器上拿到的副本是一个能干活的脑子，不是一张快照。
- **导入**——同一条路的另一头：压缩包解回来，先确认它确实是个大脑，再登记。导入绝不会盖掉已经在那里的大脑。

面板还会对每条记忆说清楚：它出自的那场对话还在不在本机。不在，就用大白话说出来——记忆本身完好，只是原话再也引不出来了。至于「查不了」的记忆，标的是**未知**，不是失窃：插件不会说自己没找过的地方丢了东西。

还有一件事，面板、提示词、工具三边口径一致：**批准不等于生效。** 人在对话进行到一半时批准了一条记忆——从那一刻起它是真的，但这个会话开头时模型拿到的并不是它。它要到下个会话才是standing knowledge。

这条只管**记忆**。大脑文件是另一回事：人直接改的文件，下一个回合就送到模型面前了——因为那是人自己的书写，不是谁「批准」出来的。

### 大脑没到的时候

绑定是一句承诺，携带大脑才是证据。两者会分家，而且分家的时候没有别的地方会吭声：

- **插件加载晚了。** 会话在插件装上（或重载）之前就已经在跑，它没等到 `agent/created`，于是绑定还在、大脑没了。模型照常回答，面板照常显示「已绑定」，而模型已经失忆。
- **被别人抢了位置。** 某个 preset 的人格被标成 *complete*，它会顶掉所有别的提示词段落。大脑还装着、在账本里，却不在提示词里了。

所以宿主会留一份「此刻哪些注入还活着」的账，并拿它做两件事：

- **补装。** 插件加载时，把还活着的会话走一遍，给那些「有绑定、没携带」的会话把大脑补回去。补装写进账本，标记为 `inject.repaired`。
- **记缺。** 补不上的会话，写成 `inject.absent`——这一条说的是「这个会话绑了大脑，却没有大脑」，而不是让人自己去推断。

管理器按会话显示真相：**正在携带** 还是 **没有携带**，并给出原因——大脑从未到达、安装失败、被别的提示词段落顶掉、运行时上下文通道断了，或者这个会话压根没在跑。

有一条限制是明说的，不是糊过去的：补装能修好插件自己的通道，但赢不过别的插件摆在模型面前的 *complete* 提示词段落。那种情况只报，不斗。

## 做梦

只会长大的大脑就是垃圾场。「做梦」是大脑里负责遗忘的那一部分。

在管理器里点**做梦**，大脑会先回答「我要改什么」，然后什么都不动：

| 做梦看到什么 | 它做什么 |
|---|---|
| 一条很久没人用过的记忆 | 把它移出投影——它还在磁盘上、还在 git 里，随时能拿回来 |
| 两条在说同一件事的记忆 | 提议保留新的那条，把旧的折进去 |
| 一条长到放不进提示词的记忆 | 提议一个短版本，指回原文 |
| 一条模型没法用名字问到的记忆 | 提议补上缺的名字 |

只有第一条是自己动手的。其余都是**提议**：和模型自己写的记忆躺在同一个审批队列里，你点「保留」才会生效。大脑不会不问一声就改写自己知道的东西；它只会忘掉不再有用的东西，而且忘掉是可逆的——git 历史里全都在。

做梦在独立的 worktree 里跑，最后一次 fast-forward 合到活的大脑上，只留一个 commit，所以正在读大脑的会话不会读到「做了一半」的大脑。如果做梦期间大脑被改过，这次做梦就作废，什么都不改。

同样的记忆、同样的时钟，永远得到同样的计划：做梦是一条规则，不是一次意见。

### 大脑什么时候自己做梦

大脑不用等人叫。两个时刻就够了：

| 时刻 | 会发生什么 |
|---|---|
| **每天夜里**（默认凌晨三点） | 每个大脑都做梦 |
| **一次压缩**——绑定了大脑的会话长到需要压缩上下文 | 这个会话所属的大脑做梦 |

时钟归宿主管，不归模型管：模型永远不会被问「是不是该忘了」。一次长对话也起不了一串梦——同一个大脑两次做梦至少隔一小时——夜里的做梦不新建会话，也不会出现在会话列表里。规则这一层不花钱；只有下面这第二层会花 token，而且要你亲口答应。

在插件配置里用 `dreamHour` 改小时数，用 `dreamNightly: false` 关掉夜里的梦，用 `dreamOnCompaction: false` 关掉压缩时的梦。

### 第二层：模型能看见的东西

上面的规则会数数：它知道时钟、知道正文有多长、知道两条记忆有哪些词重叠。但它不知道两条标题不同的记忆其实是同一件事：

> 「npm 包叫 dsh-agent-brain」
> 「我们发布用的名字改成了 dsh-agent-brain」

所以大脑可以问模型一次：那些规则放不下的两两配对，你看是不是同一件事。模型**只提议，不决定**：它写的每一条都进同一个审批队列，它指的那条记忆在你点头之前一个字节都不改。

这层**默认关闭**。模型是一张账单，账单得写上名字：

```yaml
dreamConsolidate: true       # 问模型
dreamModel: 'your-model-id'  # 问哪个
dreamProvider: 'your-route'  # 走哪条线路（可选）
dreamMaxPairs: 8             # 最多给模型看几对
```

这次调用不新建会话，走的是 harness 自己的模型服务，所以凌晨三点的那场梦不会出现在你的会话列表里。模型的回答先被检查再被相信：指了不在桌上的记忆、或者编了一种不存在的改法，都会被丢掉并记下来。模型叫不通的时候，规则自己做梦，并把这件事写在夜里的话里。

合并提议还要和它声称要合并的那两张卡片对账：两边的关键事实都得留住，不能说出两张卡都没提过的事，也不能悄悄长成另一条记忆。对不上账的提议会被驳回，理由就写在模型自己写的那几条旁边。模型负责想，不负责被相信。

## 数据落在哪

| 东西 | 位置 |
|---|---|
| 大脑资产 | `~/.agents/brain/<id>/`（可改：`DSH_AGENTS_HOME`） |
| SQLite 库 | `$DSH_HOME/storages/brain/brain.db`（可改：`DSH_HOME` 或 `databasePath`） |

## 注入块长什么样

```text
<brain-identity>
The brain bound to this session: 写作助手 (brain id: 写作助手-n7mz0a).
The content below is the identity and the rules of this brain; it is a standing instruction for this session.
It is maintained by a human, never by you. This is the brain as it stood when the session began; when the human changes the file, the newer version is delivered to you and replaces this text.
The same rule holds for the memories: approved is not in force. A memory a human approves during this session becomes standing knowledge in the next session, not in this one.
--- BEGIN BRAIN ---
# 写作助手
...
--- END BRAIN ---
</brain-identity>
```

没有时间戳、没有会话 id——两个会话的同名大脑注入出同样的前缀，缓存才活得下去。`interpolate: false`，所以大脑文件里写 `{{...}}` 不会炸。

人在会话进行到一半改了文件，头部留着上面这份，新版本走运行时上下文：

```text
<brain-update>
The brain file of this session changed: the human owner of "写作助手" (brain id: 写作助手-n7mz0a) edited /home/you/.agents/brain/写作助手-n7mz0a/BRAIN.md at 2026-12-23T13:04:11.000Z.
The text below is the new content of the brain file. It replaces the brain text that was injected at the start of this session: where the two differ, this one is the one to follow.
--- BEGIN BRAIN ---
# 写作助手
...
--- END BRAIN ---
</brain-update>
```

## 目录

```text
src/
  host/         宿主半边：SQLite、资产目录、注入、guard、记忆卡片、IPC
  client/       浏览器半边：右栏面板、输入栏药丸、标题栏按钮
  shared/       两边共用的协议与注入块格式
lib/index.js    构建产物：宿主半边
client/client.js 构建产物：浏览器半边
```

宿主半边运行时只依赖 Node 内置模块（`node:sqlite`），没有任何 `@deepseek-ai/*` 的运行时 import——那些都是 type-only，编译时擦除。因为装到 profile 里的插件解析不到 `@deepseek-ai/*`。

## IPC 路由

浏览器半边不碰数据库、不碰大脑目录，一切走 `/api/dsh-agent-brain/*`：

`state` · `list-brains` · `create-brain` · `get-brain` · `update-brain-file` · `bind-session` · `unbind-session` · `session-binding` · `audit` · `list-proposals` · `list-cards` · `approve-proposal` · `reject-proposal` · `projection` · `dream-plan` · `dream` · `client-log` · `scan-brains` · `adopt-brains` · `export-brain` · `import-brain` · `injection-status`

统一信封：`{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。

## 开发

```bash
npm install
npm run typecheck
npm run build
npm test        # 先构建，再跑测试
npm run watch   # 宿主半边和浏览器半边都热重建
```

改到 `client/client.js` 需要重建 Web 资源并刷新页面；改到 `lib/index.js` 需要重启 `dsh web`。

`npm run icon` 从 `assets/logo.svg` 重新渲染市场图标；`npm run screenshot` 用真实面板重新渲染商店截图。

## 文档

- [docs/DETAIL.zh.md](docs/DETAIL.zh.md) — 面向用户的一页说明（English: [docs/DETAIL.md](docs/DETAIL.md)）
- [docs/architecture.md](docs/architecture.md) — 两半怎么拼起来的
- [docs/publish.md](docs/publish.md) — 发版手册

## 路线图

- **M0（已完成）**：大脑目录 + git、SQLite 库、会话绑定、强制注入、写入 guard、注入账本、右栏面板、输入栏药丸。
- **M1（已完成）**：双通道注入（提示词 section + required context）、来源水印、接管检测与上报。
- **M2（已完成）**：海马——磁盘上的记忆卡片、`propose_memory` 工具、人工审批队列、`recall_memory` 工具，以及模型无法伪造的出处规则。
- **M3（已完成）**：做梦——一条确定性的遗忘流程，跑在独立 worktree 里，把久未使用的记忆移出投影，其余的合并、压缩、补名都只作提议。大脑会自己做梦：每天夜里，以及绑定的会话被压缩时。还可以加第二层，问模型那些规则放不下的两两配对——模型只提议，人来决定。
- **M4**：激活策略——模型什么时候该去查，投影长什么样。

## License

MIT
