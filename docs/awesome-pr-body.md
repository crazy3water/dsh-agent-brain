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

It gives the DeepSeek Harness an identity that lives on disk. A brain is a
directory: `BRAIN.md` with the identity, the rules, the preferences and the
taboos, a `brain.json` with the metadata, and its own git history. A session
bound to a brain carries that file as a system-prompt section from its first
turn on — the host writes it in, it does not ask the model to remember it.

The file is read once at session start and then frozen, so the injected prefix
stays byte-identical and the provider's prompt cache survives; a later edit to
`BRAIN.md` reaches the running session through the runtime context on the next
turn, and every save is a git commit. The
model may read a brain but not rewrite one: `write`, `edit` and `apply_patch`
are refused when they target a brain directory, and the refusal is written to
the ledger.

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
- [ ] My repo is at least **1 day old** — this PR was opened on day one, so the age gate fails on the first run and clears by itself within a day
- [x] `category` is one of `agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun` — `memory`
- [x] Description states what the plugin does, no superlatives
- [ ] My repo has the `dsh-plugin` topic — the topic is added right after this PR is opened; tick it once the repo carries it

**Recommended / 推荐但不强制：**

- [ ] Published to npm — `dsh-agent-brain`; tick this box only after `npm view dsh-agent-brain` shows the version (the publish is blocked on an npm token that can bypass 2FA)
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
  en: 'A brain you own: identity lives in a file on your disk, is injected into the system prompt of every session bound to it, and cannot be rewritten by the model.'
  zh: '一颗属于你的大脑：身份写在磁盘上的文件里，注入到每个绑定它的会话的 system prompt，模型自己改不了。'
icon: https://raw.githubusercontent.com/crazy3water/dsh-agent-brain/main/assets/icon-180.png
```

> The quotes around the descriptions are required: a YAML scalar that contains
> `": "` is a mapping, not a string, and the list's parser refuses the file.

## Checklist before opening the PR

- [ ] Repository is public and older than 1 day — the age gate must pass before
      the PR is merged (the gate is a snapshot and re-runs by itself).
- [ ] Repository has the [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic
      (Settings → Topics).
- [ ] `assets/icon-180.png` is committed and reachable at the `raw.githubusercontent.com`
      URL above (HTTP 200).
- [ ] `npm view dsh-agent-brain dist-tags.latest` shows `0.1.0` and the tarball
      downloads (a brand-new package name is not installable the moment
      `npm publish` returns — it can take a few minutes).
- [ ] Only `data/plugins/crazy3water__dsh-agent-brain.yml` is added — no README edits.
