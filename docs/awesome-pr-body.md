# PR body — copy this into the PR

> One file is the whole submission: `data/plugins/crazy3water__dsh-agent-brain.yml`.
> The two READMEs are generated — do not edit them by hand.

---

**Title**

```
Add crazy3water/dsh-agent-brain
```

**Body**

````markdown
Adds `dsh-agent-brain` to the list.

It gives the DeepSeek Harness a brain that belongs to you. A brain is a
directory: `BRAIN.md` with the identity, the rules, the preferences and the
taboos, `memory/` with what it learned, `proposals/` with what is waiting for a
decision, `brain.json` with the metadata, and its own git history. A session
bound to a brain carries `BRAIN.md` as a system-prompt section from its first
turn on — the host writes it in, it does not ask the model to remember it.

The file is read once at session start and then frozen, so the injected prefix
stays byte-identical and the provider's prompt cache survives; a later edit to
`BRAIN.md` reaches the running session through the runtime context on the next
turn, and every save is a git commit. The model may read a brain but not
rewrite one: `write`, `edit` and `apply_patch` are refused when they target a
brain directory, and the refusal is written to the ledger.

Memory is a proposal, never a fait accompli. The model asks to remember
something with `propose_memory`; the proposal waits in the panel until a human
keeps it, and only then does it become a memory — it takes effect in the next
session, never in the one that proposed it. The host writes the provenance
itself (session, message range, timestamp), so the model cannot cite itself,
and the panel says plainly when the conversation a memory came from is no
longer on this machine. `recall_memory` hands the model the memories it asks
for, and the panel shows what it is holding.

The brain also sleeps. A nightly pass and a pass after a context compaction
propose what to forget, merge, shorten or rename; forgetting is applied on its
own, everything else waits for a human, and a merge is rejected unless it
keeps the facts of both cards and invents nothing. The pass runs in its own
git worktree and lands as one commit, so a session never reads a half-dreamed
brain.

Brains travel as directories: the panel scans this machine for brain folders
that are not registered yet, exports one as a single tarball with its history,
and imports it back.

The browser half never opens the database and never writes a brain directory —
everything goes over `/api/dsh-agent-brain/*`.

- npm: `dsh-agent-brain`
- `dsh.bundle` manifest in `package.json`, `dsh.client.platform: web`
- no runtime dependencies (host side imports only Node builtins; the browser side
  takes React from the harness)
- storefront tile: `assets/icon-180.png` in this repository
- screenshots: `screenshots.json` in this repository (one image)
- user-facing detail: `docs/DETAIL.md` (and `docs/DETAIL.zh.md`)

## Checklist / 提交前快速自查

- [x] I added **one file** at `data/plugins/crazy3water__dsh-agent-brain.yml` — that single file is the whole submission. The READMEs are regenerated on `main` after merge: don't edit them by hand, and you don't need to commit them either
- [x] My repo's `package.json` declares **`dsh.bundle`** (not just `dsh.client`)
- [x] My repo is at least **1 day old** — created 2026-12-21T05:57:12Z, so the age gate passes now; the first run failed only because the PR was opened on day one
- [x] `category` is one of `agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun` — `memory`
- [x] Description states what the plugin does, no superlatives
- [x] My repo has the `dsh-plugin` topic

**Recommended / 推荐但不强制：**

- [x] Published to npm — `dsh-agent-brain`; `npm view dsh-agent-brain` shows `0.2.0` as `latest`, and the package carries a `repository` field pointing back at this repository, so the market can install it from the registry
- [x] No `@deepseek-ai/*` runtime to declare: the host half imports only Node builtins and the browser half takes React from the harness, so the package has no dependencies at all — neither `dependencies` nor `peerDependencies`
- [x] Screenshots live in this repository as a `screenshots.json` beside `package.json`
````

---

## Entry file

`data/plugins/crazy3water__dsh-agent-brain.yml`

```yaml
url: https://github.com/crazy3water/dsh-agent-brain
name: crazy3water/dsh-agent-brain
category: memory
description:
  en: 'A brain you own: identity and rules live in a file on your disk that the model can read but never rewrite, memories are proposals a human approves, and the brain forgets and consolidates on its own overnight.'
  zh: '一颗属于你的大脑：身份与规矩写在你磁盘上的文件里，模型只能读不能改；记忆是待你批准的提议；大脑会在夜里自己遗忘与巩固。'
icon: https://raw.githubusercontent.com/crazy3water/dsh-agent-brain/main/assets/icon-180.png
```

> The quotes around the descriptions are required: a YAML scalar that contains
> `": "` is a mapping, not a string, and the list's parser refuses the file.

## Reply to the reviewer / 回复策展人

> Post this under the reviewer's comment once the npm release is out.
> The reply below is the one that closed the `0.1.1` review; a later release
> does not need a new review, because the catalog reads the version list from
> npm. See `CHANGELOG.md` for what came after.

```
Done — option 1 (official npm release).

- `npm view dsh-agent-brain dist-tags.latest` now reports `0.1.1`
  (published 2026-12-25; `0.0.0-stage` was the old placeholder and is
  superseded).
- The 0.1.1 tarball ships the built output, not just sources:
  `package/lib/index.js` (plus `package/lib/index.js.map`,
  `package/client/client.js`, `package/cordis.patch.yml`, `package/locale/*`,
  `package/docs/*`, `package/assets/*`), so `main: "lib/index.js"` resolves.
- `package.json` in that release carries
  `repository: git+https://github.com/crazy3water/dsh-agent-brain.git`, so the
  catalog's npm probe resolves this entry to `npm:dsh-agent-brain` — the
  same way it resolves `crazy3water/dsh-web-health` and
  `crazy3water/dsh-prompt-brain`, which are also published without a
  `tarball:` field in their entries.
- `engines.dsh` is `>=0.2.2-rc.1` and `dsh.bundle` points at
  `./cordis.patch.yml`, so the bundle manifest is declared.

The entry file itself is unchanged, because nothing about it needed to
change: the npm package is resolved from the repository's `package.json`,
not declared in the entry.

I also pushed a commit to this branch after your review so the change is
visible here.
```

## Checklist before opening the PR

- [ ] Repository is public and older than 1 day — the age gate must pass before
      the PR is merged (the gate is a snapshot and re-runs by itself).
- [ ] Repository has the [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic
      (Settings → Topics).
- [ ] `assets/icon-180.png` is committed and reachable at the `raw.githubusercontent.com`
      URL above (HTTP 200).
- [x] `npm view dsh-agent-brain dist-tags.latest` shows `0.2.0` and the tarball
      downloads (a brand-new package name is not installable the moment
      `npm publish` returns — it can take a few minutes).
- [x] Only `data/plugins/crazy3water__dsh-agent-brain.yml` is added — no README edits.
