# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] — 2026-12-28

The version that makes the panel honest: it names the session it is talking
about, it only offers buttons that can do something, and it says where the
ledger is and how much of it you are not seeing.

### Added

- **The ledger is written out, one file per month** — the ledger is the only
  thing in the plugin that grows forever, so it now has a way out: *Export the
  ledger* writes the whole trail to
  `$DSH_HOME/storages/brain/ledger/YYYY-MM.jsonl`, one JSONL file per month,
  named after the month each record happened in. A ledger you can `grep` is a
  ledger you do not need a database to read. The export is itself a decision,
  so it is recorded in the ledger as `ledger.exported`.
- **The panel says where the ledger is** — the *Ledger* block names the
  database file and the export directory next to the records, so nobody has
  to guess where the trail of the plugin's decisions is kept.
- **The ledger tells you how much of it you are not seeing** — the `audit`
  route answers with `{ entries, total }` now. The panel shows the newest
  records and writes *showing the newest N of M records*, instead of letting a
  truncated list pass for the whole history.
- **A session is named, not numbered** — the *Sessions* block in the panel
  lists every session that carries a brain by its title, makes the title a
  link that opens that session, and puts an *Unbind* button next to it. A
  session id on its own says nothing about which session it is.

### Changed

- **A brain card only offers what it can do** — *Bound* and *Unbind this
  session* appear on a brain card only when the session on screen is the one
  bound to that brain. A card that is not bound no longer shows a button that
  cannot do anything, and a card bound to a different brain says plainly that
  a binding cannot be moved.
- **A session with no brain can still be given one** — when the session on
  screen is bound to nothing, every brain card grows a *Bind this session*
  button.
- **The client tolerates an older host** — the panel accepts an `audit`
  answer that carries no total, so a browser holding the new bundle against
  a host that has not been restarted yet shows the ledger instead of an empty
  pane.
- **Documentation only** — the release status page now records the catalog
  listing as done: the upstream entry
  `data/plugins/crazy3water__dsh-agent-brain.yml` is merged into
  `awesome-dsh-plugin`'s `main`, the plugin appears in the `dsh-plugin-catalog`
  index with `dsh-agent-brain@0.1.1` as its npm source, and the storefront
  page `awesome-dsh-plugin.com/p/crazy3water/dsh-agent-brain/` is live.

## [0.1.1] — 2026-12-25

The first version published to npm. It carries everything below: the brain, the
memory layer, the dreams and the repairs — one package, one number.

### Added

- **Dreaming** — the part of the brain that forgets. A deterministic pass
  reads the memory cards and decides what the brain no longer needs: a memory
  nobody has used for a long time leaves the projection, two memories that
  say the same thing are proposed for a merge, a memory too long for a
  prompt is proposed for compression, and a memory the model could not ask
  for by name is proposed a new name.
- **A dream is shown before it happens** — the panel asks the brain what it
  would change and shows the plan; nothing is applied until you say so.
- **Only forgetting happens on its own** — a demotion is applied directly
  (the card stays on disk and in git, so it can be brought back), while every
  amendment waits in the same approval queue as the model's own proposals.
  A brain may forget without asking; it may not rewrite what it knows
  without asking.
- **A dream never touches the live brain halfway** — the pass runs in its own
  `git worktree` and is fast-forwarded onto the brain as one commit, so a
  session reading the brain never catches it half-dreamed. If the brain
  changed while the dream was running, the dream is abandoned and the branch
  is kept for inspection.
- **The same dream twice** — the same memories and the same clock always
  produce the same plan: a dream is a rule, not an opinion.
- **The brain dreams by itself** — every night at three o'clock, and whenever a
  bound conversation is compacted. The clock belongs to the host: the model is
  never asked to decide that it is time to forget. A nightly dream opens no
  session and stays out of the session list; two dreams of the same brain are
  at least an hour apart. `dreamHour`, `dreamNightly` and `dreamOnCompaction`
  configure it.
- **A second layer for the dream** — the rules can count, but they cannot know
  that two memories with different titles are the same fact. When
  `dreamConsolidate` is on and a `dreamModel` is named, the brain asks the
  model once per dream about the pairs the rules could not place. The model
  proposes and a human decides: the answer lands in the same approval queue as
  everything else, the memory it is about is not touched until it is kept, and
  a proposal that names a card that was not on the table is dropped. The call
  opens no session and is off by default — a model is a bill, and the bill has
  a name on it.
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
- **A brain can be carried to another machine** — the panel exports a brain as a
  single `.tar.gz` that holds the identity file, the memory cards and the git
  history that explains how they got that way, and imports one back. Nothing
  is lost in the move, and the copy on the other machine is registered so it
  shows up in the list of brains.
- **A brain found on disk is not lost** — the brain directory is the thing that
  travels, and the ledger of known brains lives somewhere else, so a brain
  copied by hand used to exist on disk and nowhere else. The panel now scans
  the brain directory, reports what is there but unregistered, and registers it
  on request. A brain whose directory has gone is reported as missing instead
  of quietly disappearing.
- **Where a memory came from, and whether it is still there** — every memory
  says whether the conversation it was taken from is on this machine. If it is
  not, the panel says so, in plain words: the memory is intact, but the
  original words cannot be quoted. A memory whose origin simply cannot be
  checked is marked as unknown rather than accused.
- **Approved is not in force** — a human can approve a memory in the middle of
  a conversation. The memory is real from that moment on, but the session did
  not start with it, so it is not part of what the model was given when the
  session began. The injected text, the index and the recall tool now all say
  so, and the recall tells the model which of the two it is looking at.
- **A merge has to keep both memories** — when the model proposes to merge two
  memories, the proposal is checked against the two cards it claims to merge:
  it has to keep the facts of both, it may not state a fact that neither card
  mentions, and it may not quietly grow. A proposal that fails is rejected
  with the reason, next to the ones the model wrote.
- **The plugin repairs the sessions it missed** — a session that was already
  running when the plugin loaded (or was reloaded) never saw the
  `agent/created` event, so it kept its binding and silently lost its brain.
  The plugin now walks the live sessions when it loads and puts the brain back
  on the ones that are bound but not carrying it, writing `inject.repaired` to
  the ledger.
- **A missing brain is written down** — a session that is bound to a brain and
  cannot be given it is recorded as `inject.absent`, so "bound" and "carrying"
  can no longer be confused for one another.
- **The panel says whether the brain is arriving** — per session: *carrying*
  or *not carrying*, with the reason (never reached, installation failed, a
  takeover, a dead runtime-context channel, or a session that is not running).
  The live picture lives in the host; the ledger keeps the history.
- **The brain file follows the conversation** — the frozen copy stays in the
  system prompt, so the provider's cached prefix survives, and the runtime
  context carries the current file. When the human edits `BRAIN.md` while a
  session is running, the next turn of that session receives the new version in
  an update block that says plainly that it replaces the text injected at the
  start of the session. A file that was emptied or deleted says so instead of
  carrying an empty body, and the ledger records `inject.updated` with the
  path, the byte count and the time.
- **The panel says when a brain moved under a running session** — the
  injection list shows the time of the change, because the prompt still holds
  the text the session started with while the runtime context carries the
  newer one.

### Changed

- **An edit to `BRAIN.md` now reaches the running session** — it used to wait
  for the next session. The prompt's head is still frozen; the change arrives
  through the runtime context, on the turn after the edit.
- **The injected block says who owns the brain** — `It is maintained by a
  human, never by you`, and the text is described as the brain as it stood
  when the session began. The model is told that a newer version will be
  delivered when the human changes the file.
- **The ledger grew four kinds** — `memory.proposed`, `memory.approved`,
  `memory.rejected` and `memory.recalled` join the injection entries.
- **Session coordinates are tracked by the plugin** — `session.snapshotEvents()`
  is deprecated in current DSH, so the plugin subscribes to `session/event` and
  keeps the sequence number of the last user message itself.
- **The IPC surface grew one route** — `injection-status` reports the live
  state of every bound session.

## [0.1.0] — 2026-12-21

Prepared but never published: this version was staged in npm's publishing
queue and never left it, so the first version anybody could install is
`0.1.1`. The notes below describe the same code that `0.1.1` ships.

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
