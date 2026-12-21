# Contributing to dsh-agent-brain

Thanks for looking at this plugin. This file says what the project is trying
to protect, so a pull request does not quietly break it.

## Scope

`dsh-agent-brain` does one thing: it gives an agent an identity that lives in
a file, and that file is the user's, not the model's.

Changes that keep that promise are welcome:

- a brain file, its git history, the binding, the injection, the guard, the
  ledger;
- the panel, the pill, the header button;
- the host/browser split and the IPC surface;
- packaging: the manifest, the locales, the docs, the marketplace entry.

Changes that do not belong here: general-purpose memory systems, chat
history summaries, prompt marketplaces. Those are other plugins — and this
one should stay small enough that a person can read it.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test          # builds, then runs the suite in test/
npm run test:unit # the suite alone
npm run watch     # rebuild both halves on change
```

The host half runs in Node (`node:sqlite`); the browser half runs inside the
harness GUI and takes React from it. A change in `client/client.js` needs the
web assets rebuilt and the page refreshed; a change in `lib/index.js` needs
`dsh web` restarted.

`npm run icon` re-renders `assets/icon-180.png` and `assets/icon-512.png`
from `assets/logo.svg`. `npm run screenshot` re-renders the store screenshots
from the real panel component.

## Rules that matter

- **The host half has no runtime dependencies.** Only Node builtins. Every
  `@deepseek-ai/*` import must be type-only, because a plugin installed into a
  profile cannot resolve those packages. A test enforces this.
- **The browser half never touches the disk.** It talks to the host over
  `/api/dsh-agent-brain/*` and nothing else — no SQLite, no brain directory.
- **The injected prefix is byte-stable.** No timestamp, no session id, no
  anything that changes between two turns of the same session. This is what
  keeps the provider's KV cache alive.
- **The brain file belongs to the user.** The model may read it; the model may
  not write it. If you add a tool that can write files, add it to the guard.
- **Strings live in `locale/`.** The panel reads `locale/en.json` and
  `locale/zh.json`; the marketplace reads the same files. Do not inline
  user-visible text in a component.
- **Refusals are explained.** A guard that says "no" without saying why is a
  bad neighbour.

## Before you open a pull request

- [ ] `npm test` passes.
- [ ] `npm run build` leaves `lib/` and `client/` up to date and you committed
      what the build produced.
- [ ] `README.md` and `README.zh-CN.md` still describe the behaviour, and
      `docs/DETAIL.md` / `docs/DETAIL.zh.md` match them.
- [ ] `CHANGELOG.md` has an entry under `[Unreleased]`.
- [ ] New behaviour has a test in `test/`.
- [ ] Both locales carry the same keys, and the marketplace entry in
      `docs/awesome-entry.yml` still describes what the plugin does.

## Reporting a bug

Open an issue with:

- what you did, what you expected, what happened;
- the DSH version, the Node version, and the OS;
- the plugin version from `package.json`;
- the brain directory path **and** the content of `BRAIN.md` if the bug is
  about injection — but remove anything private first: a brain file is meant
  to be personal.

If the bug is about a blocked write, copy the ledger line: it carries the
tool, the path and the timestamp.
