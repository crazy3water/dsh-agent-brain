# Architecture

How the brain lives inside the DeepSeek Harness: which half owns what, where
the bytes end up, how a session acquires an identity, and why the injected
prefix stays byte-identical. For installation and daily use, see the
[README](../README.md).

> This document describes what the plugin does **today**: the cortex (one
> identity file, one binding, one forced injection, one guard) and the
> hippocampus (proposals, a human approval queue, memories on disk, and two
> tools that let the model recall and propose). The target shape that is still
> missing — dreaming, activation — is specified in [design.md](design.md).

## Contents

- [Design goals](#design-goals)
- [The two halves](#the-two-halves)
- [Storage split — files versus SQLite](#storage-split--files-versus-sqlite)
- [The injection lifecycle](#the-injection-lifecycle)
- [Byte stability](#byte-stability)
- [The guard](#the-guard)
- [The memory layer](#the-memory-layer)
- [The model-facing tools](#the-model-facing-tools)
- [The dreaming pass](#the-dreaming-pass)
- [The IPC surface](#the-ipc-surface)
- [Module map](#module-map)
- [Zero runtime dependencies](#zero-runtime-dependencies)
- [Limits encoded in the code](#limits-encoded-in-the-code)

---

## Design goals

1. **The identity is a file, not a string in a database.** A brain has to
   survive a lost session, a moved profile and a new machine. A directory with
   its own git history can; a row in SQLite cannot.
2. **The injection is forced.** It is written into the system prompt by the
   host, not requested by a prompt. Nothing depends on the model remembering
   to look at it.
3. **The model may read the brain but not rewrite it.** A model that edits its
   own constitution is a model that can be talked into anything.
4. **The harness core does not change.** No core patch, no priority games: the
   plugin uses the host services it is given.
5. **The plugin installs anywhere.** A published tarball has to work on a
   machine with no registry access.

## The two halves

The plugin is split along the line the harness draws anyway: the **host half**
runs in Node next to the agent, the **browser half** runs in the Web GUI.

```
  browser half (Web GUI)              host half (Node)                filesystem
 ─────────────────────────  ────────────────────────────────  ─────────────────────────
  sidebar tab  ─┐
  composer pill ├─ POST /api/dsh-agent-brain/* ──▶ BrainLibrary ──▶  ~/.agents/brain/<id>/
  header button ┘                              │                   BRAIN.md
        ▲                                      │                   brain.json
        │                                      ▼                   .git/
        └────── { ok: true, value } ──────  BrainStore ──▶  $DSH_HOME/storages/brain/brain.db
                                     ▲                          (index: brains, bindings, audit)
                                     │
                              BrainGuard (ctx.tools.guard)
                                     │
  model ── write / edit / apply_patch ─┴─▶ refused ──▶ audit: guard.block

  model ── propose_memory ──▶ proposals/<id>.md ──▶ audit: memory.proposed
  model ── recall_memory  ──▶ memory/<id>.md ─────▶ audit: memory.recalled (hot)

  model ── turn ──▶ system prompt ◀── section "dsh-agent-brain:identity" (frozen at session start)
```

| | Host half | Browser half |
| --- | --- | --- |
| Lives in | the Node process that hosts the agent | the Web GUI bundle |
| Owns | the SQLite index, the brain directories, the injection, the guard, the IPC routes | the sidebar tab, the composer pill, the header button |
| Talks to | the filesystem, the agent registry, the tools service | the host, over `/api/dsh-agent-brain/*` only |
| Never touches | the browser | the SQLite file and the brain directories |

The browser half never opens the database and never writes a brain directory.
It reads and writes through the routes, and the host owns every side effect.

The host half asks for two services — `connection` (which mounts the routes)
and `tools` (which owns the guard). The agent registry and the working-directory
service are looked up when they are needed rather than injected, so the plugin
still loads on a host that does not offer them.

The browser half contributes three things to the GUI:

| Contribution | Slot | What it is |
| --- | --- | --- |
| The manager | right sidebar tab | create a brain, edit `BRAIN.md`, start a session with it, rule on proposed memories, read the ledger |
| The pill | composer dock | the brain the current session is bound to, next to the harness' own usage pills |
| The button | session header utilities | the shortest way from a conversation to its manager |

The panel body is wrapped in an error boundary: a render error shows up on
screen instead of leaving the sidebar pane blank.

## Storage split — files versus SQLite

Two places, one owner each.

```
~/.agents/brain/<brain-id>/
├── BRAIN.md     the identity, the rules, the preferences, the taboos
├── INDEX.md     the projection of the memories — rebuilt, never written by hand
├── memory/      the approved cards, one file per memory
├── proposals/   the cards the model proposed and the user has not ruled on
├── brain.json   the metadata the library indexes
├── .gitignore   render products stay out of the history
└── .git/        the brain's own history
```

| Thing | Owner | Path |
| --- | --- | --- |
| Identity and rules | the human | `~/.agents/brain/<id>/BRAIN.md` |
| Memories | the human (approved) | `~/.agents/brain/<id>/memory/<card-id>.md` |
| Proposals | the model (undecided) | `~/.agents/brain/<id>/proposals/<card-id>.md` |
| Index of memories | the plugin (derived) | `~/.agents/brain/<id>/INDEX.md` |
| Metadata | the plugin | `~/.agents/brain/<id>/brain.json` |
| History | git | `~/.agents/brain/<id>/.git/` |
| Index of brains, bindings, audit | SQLite | `$DSH_HOME/storages/brain/brain.db` |
| Exported ledger | JSONL, one file per month | `$DSH_HOME/storages/brain/ledger/YYYY-MM.jsonl` |

The SQLite file is an **index**, not the source of truth:

- `brains` — who exists, and where their directory is;
- `session_bindings` — which session carries which brain;
- `audit` — what happened.

The contents of `BRAIN.md` are never stored in the database. The brain is
readable, diffable, greppable and copyable with the tools a person already has.

### Path resolution

Both roots follow the same precedence: plugin option, then environment
variable, then the default under the home directory.

| Root | Option | Environment | Default |
| --- | --- | --- | --- |
| Brain directories | `agentsHome` | `DSH_AGENTS_HOME` | `~/.agents/brain/<id>` |
| Database | `home` or `databasePath` | `DSH_HOME` | `~/.dsh/storages/brain/brain.db` |

A blank environment variable counts as unset, so it never resolves to the
current working directory. `databasePath` overrides the database file itself,
not the directory above it.

### Database

The database is opened with `node:sqlite`, which ships with Node — no native
module to compile and no ABI to keep in sync with the DSH runtime.

| Table | Columns |
| --- | --- |
| `brains` | `id`, `name`, `description`, `root`, `created_at`, `updated_at` |
| `session_bindings` | `session_id` (primary key), `brain_id` → `brains(id)` (cascade), `created_at` |
| `audit` | `id`, `kind`, `brain_id`, `session_id`, `actor`, `detail`, `created_at` |
| `schema_version` | `version`, `applied_at` |

- WAL journalling, `synchronous = NORMAL`, `foreign_keys = ON`.
- `busy_timeout = 1000`, deliberately short: `node:sqlite` is fully
  synchronous, so a lock wait blocks the host's event loop — and with it the
  Web GUI's connection.
- Migrations are forward-only. Bump `SCHEMA_VERSION` and append a migration;
  never edit one that has already been applied.
- `session_id` is the primary key of `session_bindings`, so a session can hold
  exactly one brain.

### The ledger

Every decision the plugin makes on the user's behalf is a row in `audit`:

| Kind | Actor | When |
| --- | --- | --- |
| `brain.created` | `user` | a brain directory, its template and its first commit were created |
| `brain.updated` | `user` | `BRAIN.md` was rewritten and committed |
| `session.bound` | `user` | a session was bound to a brain |
| `session.unbound` | `user` | the binding was removed |
| `inject` | `system` | a brain was frozen into a session's system prompt |
| `guard.block` | `model` | the model tried to write inside a brain directory |
| `memory.proposed` | `model` | the model proposed a memory; it waits for a human |
| `memory.approved` | `user` | a proposal became a memory |
| `memory.rejected` | `user` | a proposal was discarded; the reason is kept with it |
| `memory.recalled` | `model` | a memory was fetched and went hot |

The `detail` column carries JSON — the byte count of an injection, the tool
and the path of a blocked write.

The ledger is the one table that grows forever, so it is read in two ways and
written in a third:

- **A page for the screen.** `audit` returns the newest records plus the
  total behind them, so the panel can say *showing the newest N of M* instead
  of letting a truncated list pass for the whole history.
- **Everything for the archive.** `export-ledger` walks the whole table
  without a limit and writes it out as one JSONL file per month
  (`ledger/YYYY-MM.jsonl`), named after the month the record happened in. A
  ledger you can `grep` is a ledger you do not need a database to read.
- **A row for the export.** The export itself is a decision the plugin made,
  so it is written to the ledger as `ledger.exported`.

## The injection lifecycle

```
 1. BIND            2. FREEZE                 3. INJECT            4. NEXT SESSION
 ─────────          ──────────────────         ──────────────      ─────────────────
 panel:             agent/created              scope.systemPrompt   a new session
 "bind this         │                           .section({          bound to the
  session"          │                             name:               same brain
   │                ▼                             'dsh-agent-brain:        reads the
   ▼           read BRAIN.md                        identity',        file that is
 session_bindings  ONCE                              order:            on disk now
   row written         │                             HARNESS_          → a new,
   │                   ▼                             IDENTITY          a different
   └────────────▶ buildInjectionBlock                + 10,            frozen copy
                     │                               text: () => text, │
                     │   (captured in a closure)      interpolate:     │
                     │                                false })          ▼
                     │                                   │        audit: inject
                     ▼                                   ▼
                audit: session.bound            the system prompt of every
                                               turn of this session
```

**1. Bind.** The panel calls `bind-session`; the host writes a row into
`session_bindings` and a `session.bound` entry into the ledger. If the
session's agent already exists, the injection is installed right away —
otherwise the brain would only arrive with the next session.

**2. Freeze.** When an agent is created, the host looks up the binding, reads
`BRAIN.md` **once** and builds the block. The text is captured in a closure;
from that moment the session carries the brain it started with.

An empty `BRAIN.md` injects nothing: the section would be dropped by the prompt
assembler anyway, and skipping it keeps the ledger honest.

**3. Inject.** The frozen text is registered as a system-prompt section named
`dsh-agent-brain:identity`, ordered right after the harness identity and before the
deployment persona — the brain says who the agent is, the persona says what
role it plays. The same text is registered a second time as a *required* runtime
context, so that either channel can be taken away without taking the brain with
it (see the next section). An `inject` entry with the byte count goes into the ledger.

**4. Follow the file.** The head stays frozen — editing `BRAIN.md` during a
session must not move the system prompt, or the session loses its cached
prefix. The *runtime context* channel is the one that follows the file: it is
rendered fresh on every turn, so the turn after the edit carries the new
version, wrapped in an update block that says plainly that it replaces the
text injected at the start of the session. The ledger gets an `inject.updated`
entry with the path, the byte count and the time.

The two channels therefore answer two different questions. The head answers
*which brain is this session*: it is stable, byte-identical across sessions,
and cheap to cache. The tail answers *what does this brain say right now*:
it is fresh, and it is the one that gets followed when the two disagree.

A binding is immutable within a session. Switching brains mid-session would
give the conversation two identities, so the way out is to unbind in the panel
and start a new session.

## Two channels, and the watcher that notices when one is taken away

The brain reaches the model on **two** channels, because the harness can take
either of them away and the brain has to survive one of them.

| Channel | Where it lives | What takes it away |
| --- | --- | --- |
| Prompt section | `scope.systemPrompt.section({ name: 'dsh-agent-brain:identity', order: HARNESS_IDENTITY + 10 })` | a preset whose persona is marked `complete` — a complete section replaces **every** other section |
| Required runtime context | `scope.systemPrompt.context({ name: 'dsh-agent-brain:brain', order: WORKING_DIRECTORY − 10, required: true })` | a session that stops carrying a runtime context at all; a *non*-required context is dropped by `suppressRuntimeContext()`, a required one survives it |

The two channels are not the same carrier. The section carries the brain
**as it stood when the session began**; the context carries the brain **as it
is now**. That is why the context is the one that follows the file: the
section must stay byte-identical or the provider's cached prefix dies, while
the runtime context is re-rendered on every turn and a changed snapshot is
appended to the conversation.

So the brain is paid for twice per turn, and the two copies are not always the
same text. That price is deliberate: a brain that arrives through one channel
while the other is taken is still a brain, and a brain that arrives through
neither is no longer an agent.

The harness does not announce a takeover. There is no `preset:changed` and no
`persona:updated` event, and the assembly waterfall is not a witness either: a
complete section is restored *after* the waterfall runs, so a listener sees a
prompt the model never received. The only honest witness is the session log —
the `system/message` event carries the prompt the provider actually got.

So the plugin watches the session's own events (`src/host/takeover.ts`):

| Event | What it says | Ledger entry |
| --- | --- | --- |
| `system/message` without the brain marker (`brain id: <id>`) | the section channel was taken over | `inject.takeover` |
| `user/message` whose runtime-context snapshot no longer carries `dsh-agent-brain:brain` | the second channel was dropped | `inject.lost` |
| either channel coming back | the brain is arriving again | `inject.restored` |

Every transition is recorded **once**, not once per turn: a takeover that
repeats every turn is one fact, and a ledger that repeats itself is a ledger
nobody reads.

The watermark is `brain id: <id>` — the plugin puts it in the block it builds
(`brainMarker()` in `src/shared/protocol.ts`) and looks for it in the committed
prompt.

## The ledger says what happened; the registry says what is true

A takeover is a fact about the past: it happened, it is in the ledger, and it
stays there. But the question a human asks in the sidebar is about the
present — *is this session carrying its brain right now?* — and that question
cannot be answered by replaying a ledger, because a session that never got a
brain at all has no ledger entry either.

So the host keeps a second, in-memory picture (`src/host/injections.ts`):

| Record | Written by | Answers |
| --- | --- | --- |
| `InjectionRegistry` | `installBrainInjection()` on success, `installChannelWatcher()` on every channel transition | is this brain reaching the model, and since when |
| `inject.absent` (ledger) | `apply()` when a bound session could not be given its brain | this session is bound to a brain and does not have it |
| `inject.repaired` (ledger) | `apply()` when the sweep put the brain back | the plugin loaded late and fixed it |

The registry is deliberately in-memory: it describes the current process, not
the past. Everything that must outlive the process is in the ledger instead.

### The sweep

The plugin only sees `agent/created` for sessions that start *after* it is
loaded. A session that was already running — or one that outlived a reload of
the plugin — keeps its binding and silently loses its brain. `apply()` therefore
walks the live agents when it loads and installs the brain on the ones that are
bound but not carrying it:

```
load ──► sweep()                     # the agents service is ready
     └─► ctx.inject(['agents'], sweep)  # it showed up later
```

The sweep is idempotent (an agent that already carries an injection is
skipped), and it never touches a session that has no binding — a session with
no brain has nothing to be missing.

The decision itself lives in `src/host/sweep.ts` and is a pure function
(`agentsMissingBrain`): which live agents need a brain. Deciding is separated
from doing, because deciding is the part that can be wrong in a way that
matters — installing twice, or installing on a session that never asked for
one — and it is the part that is worth testing.

### What the sweep cannot do

It cannot put back a section that another plugin replaced with a *complete*
prompt section: that plugin owns the whole prompt, and the brain's section is
gone from the assembled result, not merely hidden. The registry reports that
state (`reason: 'takeover'`), the panel shows it, and the plugin does not
pretend the repair succeeded.

## Byte stability

The provider caches the prompt prefix. A prefix that changes every turn — by
carrying a timestamp, a session id or a counter — invalidates that cache on
every single request. The block is built so that it does not:

| Source of instability | How the block avoids it |
| --- | --- |
| Timestamp | the header carries none |
| Session id | the header carries none |
| Re-reading the file | the file is read once, at session start; the text is captured in a closure and returned by `text: () => text` |
| Section ordering | the section name is fixed (`dsh-agent-brain:identity`) and its order is derived from `HARNESS_IDENTITY` |
| Interpolation | `interpolate: false`, so a `{{...}}` inside the user-written file cannot throw |

Two sessions bound to the same brain therefore produce **byte-identical
prefixes**. That is the whole point of the format:

```
<brain-identity>
本会话绑定的大脑：{name}（brain id: {id}）。
以下内容是该大脑的身份与规矩，是本会话的常驻指令。
它由人维护，绝不由你维护。这是会话开始时的大脑；人改了文件之后，新版本会送到你面前并顶掉这一段。
--- BEGIN BRAIN ---
{BRAIN.md contents}
--- END BRAIN ---
</brain-identity>
```

The wrapper is plain text with explicit end markers because the file is
user-written: it may contain anything, including the marker text itself.

The context channel carries the same wrapper, so a reader who never sees the
head still finds the marker. When the file changes, the wrapper is what tells
the two apart: the head says `brain as it stood when the session began`, the
tail says `it replaces the brain text that was injected at the start of this
session`. The update block is a third shape, and it only ever appears in the
tail:

```
<brain-update>
The brain file of this session changed: the human owner of "{name}" (brain id: {id}) edited {path} at {timestamp}.
The text below is the new content of the brain file. It replaces the brain text that was injected at the start of this session: where the two differ, this one is the one to follow.
--- BEGIN BRAIN ---
{BRAIN.md contents}
--- END BRAIN ---
</brain-update>
```

## The guard

The guard is a veto, not a permission. The first guard that answers wins, and
a guard can only refuse — it never allows a tool to run.

```ts
const FILE_MUTATION_TOOLS = new Set(['write', 'edit', 'apply_patch'])
```

| Step | What happens |
| --- | --- |
| Tool filter | only `write`, `edit` and `apply_patch` are inspected; every other tool returns "no opinion" |
| Path | the `file_path` argument, or `path`; an absolute path is resolved as it is, a relative one against the session's committed working directory (falling back to `process.cwd()`) |
| Match | the resolved path equals a brain root, or starts with `<root>/` |
| Refusal | the tool call is refused with a human-readable message |
| Ledger | a `guard.block` entry with the tool, the path and the actor `model` |

The refusal message names the path and the brain:

```
大脑资产由人维护：模型不能改写 {path}（大脑「{name}」）。
请把修改建议交给用户，由用户在大脑面板或 BRAIN.md 里落笔。
```

The guard is synchronous, so it cannot await the asynchronous working-directory
service; it uses the committed directory instead. A brain directory is always
addressed absolutely, so the fallback does not change the outcome.

**Known limit:** `bash` is not guarded. A model with shell access can still
reach a brain directory through the shell. That gap is closed by narrowing the
sandbox, not by pretending the guard covers it.

## The memory layer

The cortex answers "who am I". The hippocampus answers "what do I already
know" — and it is the part of the plugin where the model is allowed to want
something, but not to have it.

### A proposal is not a memory

A memory enters the brain in three steps, and only the second one is the
model's to write:

```
  model                     human                     brain
  ────                      ─────                     ─────
  propose_memory ──▶ proposals/<id>.md ──approve──▶ memory/<id>.md
                        (model's words)   (panel)     (the model's words,
                                                       kept by a human)
                          │                  │
                          └──reject──▶ stays in proposals/ with the reason
```

| Rule | Why |
| --- | --- |
| The model may **propose**, never **write** | a model that rewrites its own memory can be talked into anything |
| The model may not **cite itself** | the source of a memory is filled in by the host, from the session's own coordinates |
| A rejected proposal is **kept**, not deleted | the user must be able to see what the model wanted to remember, and why it was not allowed to |
| Every decision is **one git commit** | a brain's history reads as the history of what it learned and who allowed it |

The host owns the source because a model asked to cite itself cites itself
generously. `SessionCoordinates` (`src/host/coordinates.ts`) watches the
session's own `session/event` stream and remembers the sequence number of the
last user message; when a proposal arrives, the host writes
`source = { session, messages: [lastUserSeq, currentSeq], at }` into the card.
The `session.snapshotEvents()` API is deprecated in current DSH, so the
coordinates are tracked by subscribing to the event stream instead.

### The card

A card is a markdown file with a front matter block. The fields are the ones
the user needs in order to rule on it:

| Field | Written by | What it is |
| --- | --- | --- |
| `type` | model | `decision`, `preference` or `lesson` |
| `title` | model | one line that names the memory |
| `aliases` | model | **at least two** words a future question will use to ask for it |
| `body` | model | what is true, in words that will still be true next month |
| `verification` | model | how to check that it is still true |
| `rationale` | model | why this is worth remembering |
| `source` | **host** | which session, which messages, when |
| `state` | host | `cold`, `warm` or `hot` |

The model supplies the first six and never the last two. `validateProposal()`
checks the model's half; `validateSource()` checks the host's half. Keeping
them apart is what makes the rule enforceable: the model cannot supply a
source, because the source is not a parameter of the tool.

**The aliases are the asking words.** One way to ask is not a way to find: a
memory with a single alias is a memory that cannot be retrieved by the question
it was kept for. The tool therefore asks for at least two, and the projection
always shows them.

### The index is a clue list, not the memories

`INDEX.md` is derived. It is rebuilt from the cards whenever they change, and
a hand-edited index is an index that lies — so the prompt never reads the
file; it reads `projectionLines()`, the same function that rebuilds the file.

What the model gets in the prompt is one line per memory, and the line
degrades with the memory's heat:

| State | The line | Meaning |
| --- | --- | --- |
| `hot` | `- [type] id — title — aliases: a, b — summary` | used lately; fetch it freely |
| `warm` | `- [type] id — title — aliases: a, b` | worth knowing that it exists |
| `cold` | `- [type] id — title` | the id survives; the rest is fetched on demand |

The id never goes, because a card that cannot be addressed cannot be fetched.
Heat decides the order of the lines, so what the brain used lately comes first.

### Heat

A memory that is used is a memory that was worth keeping. `recall_memory`
marks every card it returns as `hot` and writes the moment down, so a later
forgetting pass can tell a memory nobody ever needed from a memory that was
needed once. Approving a proposal promotes it to `warm`: a memory that was
just approved has been used by a human, but not by the model.

## Approved is not in force

A memory is approved by a human, and approval can happen *during* a session.
Two facts then hold at once, and the plugin keeps them apart:

- the memory is **real** — it is in `memory/`, it is in the index, it can be
  recalled;
- it is **not standing knowledge** — the session was given the brain when it
  began, and this memory was not part of that.

The standing moment of a session is written to the ledger: `inject.ts` appends
an `inject` entry when the brain is installed, and `library.standingSince()`
reads the newest one. A card carries `approvedAt` (set when a human approves
it), and the tool compares the two:

| `approvedAt` | In force? | What the model is told |
| --- | --- | --- |
| before the standing moment | yes | nothing special |
| after the standing moment | no | "approved after this session began — it joins the standing layer in the next session" |
| absent (a hand-written card) | yes | nothing special |

The rule is stated in three places, because a rule only one of them mentions
is a rule the model will not know: the injected block, the index header, and
the recall output.

## Where a memory came from

`sourceOrigin()` answers one question about a card's source: *is the
conversation it was taken from still on this machine?* The answer has three
states, and the third one matters most:

| State | Meaning |
| --- | --- |
| `local` | the session directory is here — the original words can be quoted |
| `missing` | the sessions root is here and readable, and this session is not in it |
| `unknown` | the root is missing or unreadable, or the card has no session |

`unknown` is not `missing`. A plugin that cannot look may not accuse: it says
it does not know, and the panel says the same. Only a real look that comes up
empty produces `missing`.

## A brain is a portable directory

The brain directory holds everything — the identity file, the cards, the index,
the git history — which makes it the portable thing. The SQLite library holds
the *ledger* of which brains exist, and the ledger does not travel with the
directory. Two consequences, and two routes for each:

- **A brain copied by hand** exists on disk and nowhere else. `scan-brains`
  walks the brain directory and compares it with the ledger; what is on disk
  but unregistered comes back as `unregistered`, and `adopt-brains` registers
  it. What the ledger knows but the disk does not come back as `missing`.
- **A brain that has to leave** is packed by `export-brain` into one
  `.tar.gz` — the whole directory, `.git` included, so the history that
  explains the cards travels with them. `import-brain` unpacks it, checks
  that it really is a brain, and registers it; it never overwrites a brain
  that is already there.

The archive is written by `archive.ts`, a small tar reader and writer built on
`node:zlib` — the host half still imports only Node builtins at runtime.

## The model-facing tools

Two tools, and the split between them is the design:

| Tool | What it does | What it may not do |
| --- | --- | --- |
| `recall_memory` | fetches a memory by id, or searches by a word; returns the **body** of the memory | it cannot fetch a memory of a brain this session is not bound to |
| `propose_memory` | writes a proposal that waits for a human | it cannot write a memory, and it cannot cite a source |

Both read the session from the execution context (`exec.agent.id` is the
session id), so both know *which* brain they are talking to without the model
having to say so. A session without a brain is told so plainly — the tools
answer "this session is not bound to a brain" rather than inventing a memory.

Recalling warms the brain: the returned cards are marked hot, the projection is
rebuilt, and the ledger records a `memory.recalled` entry.

The index in the prompt is the clue; the tool is the fetch. The model is told
so in the tool description, because a model that reads the index as the memory
will quote a one-line summary as if it were the whole thing.

## The dreaming pass

A brain that only grows is a landfill. The dreaming pass is the part of the
brain that forgets, and it is deliberately **not** a model call.

### Rules, not opinions

`planDreaming(root)` reads the cards and returns a plan. It is a pure
function of the cards and the clock: the same memories and the same clock
always produce the same plan, and the plan is computed without touching a
file. That is what makes a dream reviewable — the user can be shown what
would be forgotten before anything is forgotten.

Four rules, in the order they are checked:

| Rule | What it notices | What it proposes |
| --- | --- | --- |
| `stale` | a card nobody has used for `staleAfterDays` (30 by default) | demotion: the card leaves the projection |
| `conflict` | two cards of the same type with the same title | an amendment: the newer body wins, the older one is folded into it |
| `oversized` | a body longer than `oversizedAfterChars` (600 by default) | an amendment: a short body that points at the original |
| `alias-gap` | a card the model could not ask for by name | an amendment: the missing names, taken from the title and the text |

### Only forgetting happens on its own

A demotion is applied directly. A memory that stopped being useful is not a
decision a human has to make, and it is reversible: the card stays on disk,
the git history keeps it, and a later pass can bring it back.

Every amendment is a **proposal**. It is written to `proposals/` and waits in
the same approval queue as the model's own memories. This is the line the
whole design rests on: the brain may forget on its own, but it may not
rewrite what it believes without asking.

### The worktree

The pass runs in a `git worktree` of the brain, on a branch named
`dream/<stamp>`, and is fast-forwarded onto the live brain afterwards:

```
plan → worktree add → apply → commit ("dream: N demotion(s), M proposal(s)")
      → merge --ff-only → worktree remove → branch -D
```

Two consequences fall out of this:

- A session reading the brain never catches it half-dreamed. The live tree
  changes in one fast-forward, which is one commit.
- If the brain changed while the dream was running, the merge refuses, the
  dream is abandoned, and **the branch is kept** — a dream that could not be
  applied is not thrown away, because it might still be worth looking at.

Before the worktree is opened, anything still uncommitted in the brain is
committed as `brain: pending changes`. The plugin commits its own writes as
it makes them, so what is left over was most likely written by a human — and
the worktree has to be a copy of what the model would actually read.

### What a dream cannot do

- It cannot change a card's **source**. Provenance is the thing that makes a
  memory checkable, and a pass that could rewrite it would be a pass that
  could forge it.
- It cannot write a memory. It can only draft a proposal.
- It cannot run without a clock. There is no "now" to compare against, so
  there is no staleness.

### When the dream runs by itself

`src/host/dreaming/triggers.ts` owns the two clocks of the brain. Neither of
them is the model's:

| Trigger | Signal | What it does |
| --- | --- | --- |
| The night | a timer armed for the next three o'clock (`dreamHour`) | dreams every brain |
| The compaction | the session log event `compaction/summary` | dreams the brain bound to that session |

Two decisions make this safe.

**The dream never opens a session.** A dream that needed a conversation would
put a visible chat in the session list at three in the morning, and would cost
tokens every night for every brain. The deterministic pass needs none of it:
it reads the cards, compares them against the clock and writes the result.
The optional model layer (below) also opens no session — it calls the
harness's model service directly — but it does cost tokens, and only when it
is switched on.

**The clock is the host's.** The model is never asked whether it is time to
forget — a model that may decide to forget is a model that may forget what
matters. The compaction trigger is the same kind of signal: the host sees
that a conversation got long, and the host decides to consolidate.

Two dreams of the same brain are at least an hour apart
(`minIntervalMinutes`), so a single long conversation cannot start a dozen
dreams. The nightly trigger re-arms itself after every run, counting from the
moment it woke up, so a dream that runs late does not push the next one to
the minute.

### The second layer of the dream

The rules above can count: the clock, the length of a body, the words two
memories share. They cannot know that two memories with different titles are
the same fact. `src/host/dreaming/consolidate.ts` closes that gap in three
steps.

**Pick the pairs the rules could not place.** `selectConsolidationCandidates`
scores every pair of memories of the same type by shared tokens, shared
aliases and title similarity. A pair that scores high enough to be the same
thing is not a question for the model — the rules decide it. What is left are
the pairs that *might* be the same thing: enough overlap to be worth a
question, not enough to answer it.

**Ask the model once.** `buildConsolidationPrompt` writes one question — the
two cards in full, why they were paired, and a closed list of answers
(`merge`, `split`, `retitle`, `keep-both`, `alias-gap`) with the rule that
the model may only propose. `src/host/dreaming/model.ts` sends it through
`ctx.llm.stream` with `temperature: 0` and `maxTokens:
DEFAULT_DREAM_MAX_TOKENS`, without a session.

**Check the answer before believing it.** `parseConsolidationReply` accepts
JSON out of plain text, out of a fenced block, or out of a reply that has
prose around it. `validateProposal` then drops anything that names a card
that was not on the table, a kind that does not exist, or a proposal with no
reason attached — each rejection is reported in the notes rather than
silently dropped.

**Check the words against the cards.** A proposal can pass every structural
rule and still be wrong: a merge that quietly drops half of what one card
said, or that states a fact neither card mentions. `crossCheckProposal` reads
the proposal against the two cards it claims to merge, and rejects it when:

| Check | Rule |
| --- | --- |
| coverage | the merged body keeps at least half of each card's salient terms |
| invented facts | no number, version or name that neither card mentions |
| length | the merged body is at most 1.5× the two bodies together |

`expand` is held to the target card's own terms (half of them, at most twice
the length); `supersede` is allowed to state the fact it corrects, but must
still keep the topic (15% coverage is enough there — the point of a
supersede is to say something new). A card with too few terms to measure is
exempt: a short sentence has nothing to lose.

The terms are the card's **own** salient terms, not a global keyword list.
That distinction is the whole point: a stop-word list works on English and
fails on Chinese, where most characters are not words, and a filter that
erases every proper noun erases exactly the facts a merge must not lose.

What comes out is a **proposal**, exactly like a proposal the model made
during a conversation: it waits in the approval queue, and the memory it is
about is not touched until a human keeps it. The layer never writes to
`memory/` itself.

| Setting | Meaning |
| --- | --- |
| `dreamConsolidate` | off by default; `true` asks the model |
| `dreamModel` | the model id — without it the layer stays off, loudly |
| `dreamProvider` | the provider route; defaults to the first registered one |
| `dreamMaxPairs` | how many pairs are shown to the model at once (default 8) |

If the model cannot be reached, the dream still happens: the rules do the
work alone and the night says so in its notes.

## The IPC surface

Every route is a `POST` under `/api/dsh-agent-brain/`, with a JSON body and the same
envelope:

```jsonc
{ "ok": true,  "value": { /* … */ } }
{ "ok": false, "error": { "code": "brain/not-found", "message": "…" } }
```

| Route | Body | Value |
| --- | --- | --- |
| `state` | — | `{ enabled, brains, bindings, audit, ledgerPath, ledgerDir }` — counters and where the ledger is kept |
| `list-brains` | — | `{ brains }` — newest first |
| `create-brain` | `{ name, description? }` | `{ brain }` |
| `get-brain` | `{ id }` | `{ brain }` — including the current `content` |
| `update-brain-file` | `{ id, content }` | `{ brain }` — the file was written and committed |
| `bind-session` | `{ sessionId, brainId }` | `{ binding }` |
| `unbind-session` | `{ sessionId }` | `{ removed }` |
| `session-binding` | `{ sessionId }` | `{ binding, brain }` — both `null` when unbound |
| `audit` | `{ brainId?, sessionId?, limit? }` | `{ entries, total }` — newest first; `total` is the whole trail, `entries` is the page |
| `list-proposals` | `{ brainId }` | `{ proposals }` — the cards waiting for a decision |
| `list-cards` | `{ brainId }` | `{ cards }` — the approved memories |
| `approve-proposal` | `{ brainId, id }` | `{ card }` — it moved to `memory/` |
| `reject-proposal` | `{ brainId, id, reason }` | `{ card }` — it stays in `proposals/`, with the reason |
| `projection` | `{ brainId }` | `{ text }` — the index as the model sees it |
| `dream-plan` | `{ brainId }` | `{ demotions, amendments, findings }` — what a dream would do |
| `dream` | `{ brainId }` | the same, plus `{ committed, notes }` — what it did |
| `client-log` | `{ where, detail, level? }` | `{ logged }` |
| `scan-brains` | — | `{ registered, unregistered, missing }` — what is on disk and what is not |
| `adopt-brains` | — | `{ registered, missing }` — the unregistered ones, now registered |
| `export-brain` | `{ id, path? }` | `{ id, path, files, bytes }` — one `.tar.gz` with the history |
| `import-brain` | `{ path\|archiveBase64, id?, overwrite? }` | `{ id, name, root, files, registered }` |
| `export-ledger` | — | `{ dir, files, entries, bytes }` — the whole trail, one JSONL file per month |
| `injection-status` | — | `{ sessions }` — per session: is the brain reaching the model right now, and why not |

Error codes are stable strings: `dsh-agent-brain/bad-json`, `dsh-agent-brain/bad-request`,
`brain/not-found`, `brain/exists`, `brain/bad-name`, `brain/too-large`,
`brain/import-failed`, `brain/not-a-brain`, `brain/no-ledger-dir`,
`card/not-found`, `card/missing-field`, `card/bad-type`,
`dsh-agent-brain/internal`.

`client-log` exists because the browser console is not reachable from a server
console. A client-side failure is forwarded to the host log instead of dying
in the tab.

## Module map

```
src/
├── host/                 the host half — Node builtins only at runtime
│   ├── index.ts          plugin entry: open the database, register everything
│   ├── db.ts             schema, WAL, forward-only migrations (node:sqlite)
│   ├── store.ts          repository layer (brains / bindings / audit)
│   ├── library.ts        what a brain is: directory, git, binding rules, memories
│   ├── brains.ts         the asset directory: create, read, write, commit
│   ├── inject.ts         the injection and the guard
│   ├── takeover.ts       the channel watcher: notices when the brain is taken away
│   ├── injections.ts     the live picture: which brains are reaching the model now
│   ├── sweep.ts          the repair: which live sessions are missing their brain
│   ├── card.ts           the card contract: fields, validation, serialisation
│   ├── card-error.ts     the card error codes
│   ├── cards.ts          the hippocampus on disk: memory/, proposals/, INDEX.md
│   ├── dreaming/
│   │   ├── pass.ts       the rules: what a dream would change
│   │   ├── run.ts        the worktree: how a dream reaches the live brain
│   │   ├── triggers.ts   the clocks: the night and the compaction
│   │   ├── consolidate.ts the second layer: the pairs the rules cannot place
│   │   └── model.ts      the one question the model is allowed to answer
│   ├── coordinates.ts    the session coordinates that make a source provable
│   ├── provenance.ts     where a memory came from, and whether it is still here
│   ├── ledger.ts         the ledger on disk: one JSONL file per month
│   ├── portability.ts    the brain directory as a portable thing: pack and restore
│   ├── archive.ts        a small tar.gz reader and writer (no runtime dependency)
│   ├── memory-tools.ts   recall_memory and propose_memory
│   ├── ipc.ts            the /api/dsh-agent-brain/* routes and the envelope
│   └── paths.ts          $DSH_HOME / $DSH_AGENTS_HOME resolution
├── client/               the browser half
│   ├── index.tsx         register the sidebar tab, the composer pill, the header button
│   ├── panel.tsx         the brain manager panel and the approval queue
│   ├── pill.tsx          the composer dock pill
│   ├── header-button.tsx the session header entry
│   ├── manager.ts        open the manager
│   ├── api.ts            the host IPC client
│   ├── inject.ts         the inject faces of the header slot
│   ├── context.ts        the injected client context
│   ├── bus.ts            panel ↔ pill change notification
│   ├── error-boundary.tsx
│   ├── icons.tsx
│   ├── i18n.ts           the built-in strings
│   └── styles.ts         the panel styles
└── shared/
    └── protocol.ts       the wire protocol and the injection block text

lib/index.js              build output — the host half
client/client.js          build output — the browser half
```

`src/shared/protocol.ts` holds the wire types and the block format, so the two
halves cannot drift apart on the text that ends up in the model's context.

## Zero runtime dependencies

A plugin installed in a profile **cannot resolve `@deepseek-ai/*` packages at
runtime** — the profile's `node_modules` carries only a handful of unrelated
packages, and the harness injects its own services through the plugin context.

So:

- every `@deepseek-ai/*` import in the host half is an `import type`, which
  esbuild erases at build time;
- the host half imports only Node builtins at runtime — `node:sqlite`,
  `node:fs`, `node:path`, `node:os`, `node:child_process`;
- the browser half takes React from the harness: the bundle keeps
  `require("react")` as a runtime call into the GUI's own React instance;
- `@deepseek-ai/cordis` is an optional peer dependency.

The built host bundle therefore imports nothing but `node:*`, and the published
tarball installs and runs with no registry access.

## Limits encoded in the code

| Limit | Value | Behaviour |
| --- | --- | --- |
| `BRAIN.md` size | 8 KiB (`BRAIN_FILE_MAX_BYTES`) | a save that exceeds it is **refused** (`brain/too-large`), never truncated — a silently shortened brain is a brain the user did not write |
| Brain id | slug plus a short random suffix | the slug keeps the directory readable, the suffix keeps two brains with the same name apart |
| Binding per session | one | `session_id` is the primary key of `session_bindings` |
| Guarded tools | `write`, `edit`, `apply_patch` | `bash` is **not** guarded — narrow the sandbox instead |
| Aliases per memory | 2 | one way to ask is not a way to find |
| Cards per recall | 3 | the rest is a second call, not a longer answer |
| Memory index size | 8 KiB (`BRAIN_INDEX_MAX_BYTES`) | the index is a clue list; the bodies are fetched one at a time |
