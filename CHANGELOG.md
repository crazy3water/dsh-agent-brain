# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **A hippocampus** — a brain now has a memory layer beside its identity: a
  directory of memory cards, an index that the prompt carries, and two tools
  the model can call.
- **`propose_memory`** — the model can *propose* a memory: a decision, a
  preference, a lesson. The proposal waits in `proposals/` until a human
  approves it in the panel; only then does it become a memory in `memory/`.
  The model can never write a memory itself.
- **`recall_memory`** — the model fetches a memory by id, or searches for one
  by word. A memory that is fetched goes hot, so it survives the next
  forgetting pass.
- **An approval queue in the panel** — every proposal is shown with its body,
  the words it will be found by, how to check it, why it is worth keeping and
  the session it came from. Discarding keeps the proposal and your reason.
- **A source the model cannot forge** — the session, the message range and the
  timestamp of a memory are written by the host from the session's own event
  stream. The model does not get to cite itself.
- **A derived index** — `INDEX.md` lists one line per memory, hottest first.
  It is rebuilt from the cards whenever they change; the prompt never reads
  the file, so a hand-edited index cannot lie to the model.
- **Two channels instead of one** — the brain is now injected both as the
  system-prompt section `dsh-agent-brain:identity` and as a *required* runtime
  context `dsh-agent-brain:brain`. A persona preset marked `complete`
  replaces every other section; a required context survives that, so the brain
  arrives either way.
- **A watermark in the block** — the injected text carries `brain id: <id>`, so
  the plugin can tell "the brain is missing from the prompt" from "the brain is
  in the prompt".
- **A watcher that notices a takeover** — the harness has no event for a
  persona taking over the prompt, and the assembly waterfall runs *before* a
  complete section is restored, so neither can be trusted as a witness. The
  plugin watches the session's own events instead and writes `inject.takeover`,
  `inject.lost` and `inject.restored` to the ledger — once per transition, not
  once per turn.

### Changed

- **The ledger grew four kinds** — `memory.proposed`, `memory.approved`,
  `memory.rejected` and `memory.recalled` join the injection entries.
- **Session coordinates are tracked by the plugin** — `session.snapshotEvents()`
  is deprecated in current DSH, so the plugin subscribes to `session/event` and
  keeps the sequence number of the last user message itself.

## [0.1.0] — 2026-12-21

The first release. The plugin installs as a bundle, puts a brain panel in the
right sidebar, a brain pill under the composer and a brain button in the
session header.

### Added

- **A brain is a directory** — `~/.agents/brain/<id>/` holds `BRAIN.md`, the
  metadata file and its own git repository. Copying the directory copies the
  brain, rules and history included.
- **SQLite index** — `$DSH_HOME/storages/brain/brain.db` remembers which brains
  exist, which session is bound to which brain and what happened.
- **Forced injection** — a bound session gets the brain file frozen into a
  system-prompt section (`dsh-agent-brain:identity`). The prefix is byte-stable for
  the whole session, so the provider's cache survives the turn.
- **Write guard** — `write`, `edit` and `apply_patch` are refused when they
  target a brain directory, and every refusal is written to the ledger.
  `bash` is not covered yet; that gap is closed by narrowing the sandbox.
- **Injection ledger** — creations, bindings, injections and blocked writes are
  all recorded and readable in the panel.
- **The panel** — create a brain, edit `BRAIN.md`, start a session with it,
  read the ledger.
- **The composer pill** — shows which brain the session carries, next to the
  usage readout.
- **The header button** — a shortcut from a conversation to its brain.

### Changed

- **The package is now `dsh-agent-brain`** — the name `dsh-brain` was already
  taken on npm.
- **The interface reads its strings from `locale/en.json` and
  `locale/zh.json`** — one source of truth for the panel and for the
  marketplace listing. The browser picks the dictionary from its own locale.
- **The injected block, the guard refusal and the host error messages are in
  English** — they are read by models and by logs, not by the panel.
- **`BRAIN.md` starts from a bilingual template** — the headings carry both
  languages because the file is the user's own to rewrite.

### Notes

- The host half has no runtime dependencies: only Node builtins
  (`node:sqlite`). Every `@deepseek-ai/*` import is type-only and is erased at
  build time.
