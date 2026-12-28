# dsh-agent-brain

Give the DeepSeek Harness a brain that belongs to **you**.

A *brain* is a directory. It holds the identity, the rules, the preferences and the taboos of an agent. It lives on your disk, you maintain it, git records its history, and it is **forced** into the system prompt of every session bound to it.

The model can read it. The model cannot rewrite it.

```text
~/.agents/brain/writing-assistant-n7mz0a/
  BRAIN.md      ← identity and rules. Injected into every turn.
  INDEX.md      ← the index of what this brain remembers. Rebuilt automatically.
  memory/       ← the memories a human approved
  proposals/    ← the memories the model proposed, waiting for a decision
  brain.json    ← metadata, for the plugin index
  .gitignore
  .git/         ← the brain's own history
```

## The problem it solves

An agent has no continuity by default. Open a new session and it is a blank
sheet — the twenty messages you spent setting the ground up are gone.

The usual answers are both weak. "Put the memory in the context" does not fit
(and gets flushed anyway). "Let the model summarize it" lets the summary drift,
because the model is both the player and the judge.

`dsh-agent-brain` moves the thing to a different place: **identity is not
something a model infers, it is a file.**

- The file is written by a human, and the model cannot change it → a rule
  cannot be quietly rewritten by the model's own "improvements";
- The file is on disk, not in a session log → the brain survives a lost
  session, a moved plugin, a new machine;
- Every brain is its own git repository → what changed, when and why is all
  still there.

## Four design constraints

**1. A brain is a directory, not a string in a database.**
The assets live in `~/.agents/brain/<id>/`. SQLite
(`$DSH_HOME/storages/brain/brain.db`) is only an index: who exists, which
session is bound to which brain, what happened. Copying one directory copies
the brain — rules and history included.

**2. The injection is forced and byte-stable.**
Once a session is bound, `BRAIN.md` is read once at session start and frozen
into a system-prompt section (`dsh-agent-brain:identity`). It does not depend on
the user remembering to paste anything: the host writes it into the prompt.
Because the text does not change during the session, the prompt prefix stays
byte-identical and the provider's KV cache survives the turn.

The brain is also registered as a *required* runtime context
(`dsh-agent-brain:brain`), and that one follows the file: it is re-rendered on
every turn, so an edit made while the session runs reaches the model on the
next turn without moving the prompt's head. A persona preset marked `complete` replaces every
other prompt section, and the harness has no event for that — so the plugin
watches the session's own log instead and writes `inject.takeover` to the
ledger the moment the brain stops arriving. See
[docs/architecture.md](docs/architecture.md#two-channels-and-the-watcher-that-notices-when-one-is-taken-away).

**3. The model cannot rewrite its own constitution.**
`write`, `edit` and `apply_patch` are refused when their target lands inside
a brain directory, and the model gets a human-readable answer: *the brain
assets are maintained by a human; hand the change over to the user.* Every
refusal is written to the ledger.

**4. A memory is a proposal until a human says otherwise.**
The model may *propose* a memory with `propose_memory`; it may never write
one. The proposal waits in `proposals/` until you approve it in the panel, and
only then does it become a memory in `memory/`. The model cannot cite itself
either: the source of every memory — session, message range, timestamp — is
written by the host, from the session's own coordinates.

> Known limit: the guard does not cover `bash`. A model that can run shell
> commands can still reach a brain directory through the shell. That gap is
> closed by narrowing the sandbox, not by pretending the guard covers it.

## Where this sits

The memory-hierarchy shape is not new. [Letta's MemFS](https://docs.letta.com/concepts/memfs)
and [Hermes' persistent memory](https://hermesagent.com/docs/user-guide/features/memory)
both put a bounded, always-injected layer in front of a larger store — and both
let the agent own its own memory.

`dsh-agent-brain` keeps the validated shapes and changes three things:

- **The constitution is human-owned.** The model may *propose* a memory; a human
  approves it. In both products above, the agent decides what it keeps.
- **The brain attaches to a session, not to an agent.** Any session can bind
  any brain, and several brains can coexist on one machine.
- **Every memory carries its origin** — session, message range, timestamp — so
  you can walk back to the sentence it came from.

The full reasoning, the target layout, the write contract and the roadmap are
in [docs/design.md](docs/design.md).

## Install

```bash
# from npm
dsh plugin --profile web add dsh-agent-brain

# or from a checkout
dsh plugin --profile web add /path/to/dsh-agent-brain
```

Restart `dsh web` afterwards.

## Use it

- **The "Brain" tab in the right sidebar**: create a brain, edit its
  `BRAIN.md`, start a session with it, rule on the memories the model
  proposed, read the injection ledger.
  - A brain card grows the *Bound* and *Unbind this session* buttons only
    when **this session is bound to that brain**. A card that is not bound
    does not show them — a button that cannot do anything is a button that
    only wastes a click.
  - The *Sessions* block lists every session that carries a brain: its
    **title** (not a bare id), the title is a link that opens the session,
    and there is an *Unbind* button next to it.
  - The *Ledger* block says **where the ledger is**
    (`$DSH_HOME/storages/brain/brain.db`) and where it is **split by month**
    when exported (`$DSH_HOME/storages/brain/ledger/YYYY-MM.jsonl`). Only
    the newest records are on screen, and the block says so — *showing the
    newest N of M records* — instead of pretending the screen is the whole
    history.
- **The pill under the composer**: shows which brain this session is bound
  to; click it to open the manager. It sits in the same row as the usage
  readout and speaks the same visual language.
- **The session header button**: a shortcut straight into the manager.

After creating a brain, press *Start a session with it* — the new session
carries it.

**Switching brains means switching sessions.** A session has exactly one
brain: two identities in one conversation is worse than none. Unbind in the
panel, then start a new session.

An edit to `BRAIN.md` reaches the running session on its **next turn** — the
head of the prompt stays frozen so the provider's cached prefix survives, and
the new version arrives in the runtime context, which is where a changed
snapshot is appended to the conversation. Saving the file is one git commit.

The panel says that this happened: a session whose brain file moved shows the
time of the change next to its injection, because the prompt still holds the
text the session started with while the context carries the newer one.

### What the model can and cannot do with a memory

| The model | The human |
|---|---|
| `propose_memory` — writes a proposal | approves or discards it, with a reason |
| `recall_memory` — fetches a memory by id or word | sees which memories exist and where they came from |

The prompt carries the **index** of the memories — one line each, the hottest
first — and the model fetches the body it needs with `recall_memory`. A
memory that is used goes hot, so it survives the next forgetting pass.

### Moving a brain, and where a memory came from

A brain is a directory. Everything it knows is in it: the identity file, the
memory cards, the index, and the git history that explains how the cards got
that way. That makes it portable — and portable things get lost.

The manager in the sidebar therefore has three buttons that answer the
questions a moved brain raises:

- **Scan this machine** — the brain directory is the thing that travels, while
  the ledger of known brains lives somewhere else entirely. A brain copied by
  hand used to exist on disk and nowhere else, so it could not be seen, bound
  or used. The scan reports what is on disk but unregistered, and registers it
  on request. A brain whose directory has gone is reported as missing rather
  than quietly disappearing.
- **Export** — one `.tar.gz` holding the whole brain, history included. Copy it
  anywhere; the copy is a working brain, not a snapshot of one.
- **Import** — the other end of the same road: the archive comes back, is
  checked to be a brain, and is registered. An import never overwrites a brain
  that is already there.

The panel also says, for every memory, whether the conversation it was taken
from is still on this machine. When it is not, it says so in plain words: the
memory itself is intact, but the original words cannot be quoted any more. A
memory whose origin simply cannot be checked is marked *unknown* rather than
accused — the plugin will not report a missing origin it has not looked for.

And one thing the panel, the prompt and the tool all agree on: **approved is
not in force.** A human can approve a memory in the middle of a
conversation. The memory is real from that moment on, but the session did not
start with it, so it is not part of what the model was given when the session
began. It becomes standing knowledge in the next session.

That rule is about **memories**. The brain file is a different thing: it is
the human's own writing, so an edit reaches the model on the next turn —
there is nobody to approve it.

### When the brain does not arrive

A binding is a promise. Carrying the brain is the proof, and the two can come
apart in ways nothing else would notice:

- **The plugin loaded late.** A session that was already running when the
  plugin was installed — or when it was reloaded — never saw the `agent/created`
  event, so it kept its binding and silently lost its brain. The agent keeps
  answering, the panel keeps showing a bound brain, and the model has amnesia.
- **Somebody else took the section.** A preset whose persona is marked
  *complete* replaces every other prompt section. The brain is still installed,
  still in the ledger, and no longer in the prompt.

So the host keeps a live picture of every injection it installed, and does two
things with it:

- **The sweep.** When the plugin loads, it walks the sessions that are still
  alive and puts the brain back on the ones that are bound but not carrying it.
  The repair is written to the ledger as `inject.repaired`.
- **The absence.** A session that cannot be given its brain is written down as
  `inject.absent` — an entry that says *this session is bound to a brain and
  does not have it*, rather than leaving the failure to be inferred.

The manager shows the truth per session: **carrying** or **not carrying**, with
the reason — the brain never reached it, the installation failed, another
prompt section took its place, the runtime-context channel died, or the session
is simply not running.

One limit is stated rather than papered over: the sweep can restore the
plugin's own channels, but it cannot win against a *complete* prompt section
that another plugin put in front of the model. That case is reported, not
fought.

## Dreaming

A brain that only ever grows is a landfill. The dreaming pass is the part of
the brain that forgets.

Press **Dream** in the manager and the brain is asked what it would change.
It answers with a plan, and nothing happens yet:

| The pass notices | What it does |
|---|---|
| a memory nobody has used for a long time | takes it out of the projection — it stays on disk, in git, and can be brought back |
| two memories that say the same thing | proposes keeping the newer one, with the older one folded into it |
| a memory too long to sit in a prompt | proposes a short version that points at the original |
| a memory the model could not ask for by name | proposes the missing names |

Only the first is applied on its own. The rest are **proposals**: they wait
in the same approval queue as the model's own memories, and they are applied
only when you keep them. The brain never rewrites what it knows without
asking; it only forgets what has stopped being useful, and forgetting is
reversible — the git history has everything.

A dream runs in its own worktree and is fast-forwarded onto the live brain
in one commit, so a session that is reading the brain never catches it
half-dreamed. If the brain changed while the dream was running, the dream is
abandoned and nothing is applied.

The same memories and the same clock always produce the same plan: a dream
is a rule, not an opinion.

### When the brain dreams by itself

The brain does not wait to be asked. Two moments are enough:

| Moment | What happens |
|---|---|
| **Every night** (three o'clock in the morning, by default) | every brain dreams |
| **A compaction** — a conversation bound to a brain grew long enough to be compacted | the brain of that conversation dreams |

The clock belongs to the host, never to the model: the model is never asked
to decide that it is time to forget. One long conversation cannot start a
dozen dreams — two dreams of the same brain are an hour apart at the very
least — and the nightly dream never opens a session, so it shows up nowhere
in the session list. The rules cost nothing; only the second layer below
spends tokens, and only when you ask it to.

Set the hour with `dreamHour` in the plugin configuration, switch the nightly
dream off with `dreamNightly: false`, and switch the compaction dream off
with `dreamOnCompaction: false`.

### The second layer: what a model can see

The rules above can count. They know the clock, the length of a body and the
words two memories share — but they do not know that two memories with
different titles are the same fact:

> "the npm package is called dsh-agent-brain"
> "the name we publish under was changed to dsh-agent-brain"

So the brain can ask a model, once per dream, about the pairs it could not
place. The model **proposes**; it never decides. Every proposal it writes
lands in the same approval queue as everything else, and the memory it is
about is not touched until you keep it.

The layer is **off by default**. A model is a bill, and the bill has a name
on it:

```yaml
dreamConsolidate: true       # ask the model
dreamModel: 'your-model-id'  # which one
dreamProvider: 'your-route'  # which provider (optional)
dreamMaxPairs: 8             # how many pairs are shown at most
```

The call does not open a session: it goes through the harness's own model
service, so a 3 a.m. dream never appears in your session list. The answer is
checked before it is believed — a proposal about a memory that was not on the
table, or of a kind that does not exist, is dropped and reported. If the
model cannot be reached, the rules dream alone and the night says so.

A merge is checked against the two cards it claims to merge: it has to keep
the facts of both, it may not state a fact that neither card mentions, and it
may not quietly grow into a different memory. A proposal that fails the check
is rejected with the reason, next to the ones the model wrote. The model is
asked to think, not to be believed.

## What it looks like on disk

| Thing | Where |
|---|---|
| Brain assets | `~/.agents/brain/<id>/` (override: `DSH_AGENTS_HOME`) |
| SQLite index | `$DSH_HOME/storages/brain/brain.db` (override: `DSH_HOME`) |

## The injected block

```text
<brain-identity>
The brain bound to this session: writing assistant (brain id: writing-assistant-n7mz0a).
The content below is the identity and the rules of this brain; it is a standing instruction for this session.
It is maintained by a human, never by you. This is the brain as it stood when the session began; when the human changes the file, the newer version is delivered to you and replaces this text.
The same rule holds for the memories: approved is not in force. A memory a human approves during this session becomes standing knowledge in the next session, not in this one.
--- BEGIN BRAIN ---
# writing assistant
...
--- END BRAIN ---
</brain-identity>
```

No timestamp, no session id — two sessions bound to the same brain produce
the same prefix, which is what keeps the cache alive. `interpolate: false`,
so `{{...}}` inside `BRAIN.md` is safe.

When the human edits the file mid-session, the head keeps this text and the
runtime context carries the new one:

```text
<brain-update>
The brain file of this session changed: the human owner of "writing assistant" (brain id: writing-assistant-n7mz0a) edited /home/you/.agents/brain/writing-assistant-n7mz0a/BRAIN.md at 2026-12-23T13:04:11.000Z.
The text below is the new content of the brain file. It replaces the brain text that was injected at the start of this session: where the two differ, this one is the one to follow.
--- BEGIN BRAIN ---
# writing assistant
...
--- END BRAIN ---
</brain-update>
```

## Layout

```text
src/
  host/         the host half: SQLite, brain assets, injection, guard, memory cards, IPC
  client/       the browser half: the sidebar panel, the composer pill, the header button
  shared/       the wire protocol and the injection block
lib/index.js     build output: the host half
client/client.js build output: the browser half
```

The host half imports nothing but Node builtins (`node:sqlite`) at runtime.
Every `@deepseek-ai/*` import is type-only and is erased at build time,
because a plugin installed into a profile cannot resolve those packages.

## IPC surface

The browser half never touches the database and never touches a brain
directory. Everything goes through `/api/dsh-agent-brain/*`:

`state` · `list-brains` · `create-brain` · `get-brain` · `update-brain-file` ·
`bind-session` · `unbind-session` · `session-binding` · `audit` ·
`list-proposals` · `list-cards` · `approve-proposal` · `reject-proposal` ·
`projection` · `dream-plan` · `dream` · `client-log` ·
`scan-brains` · `adopt-brains` · `export-brain` · `import-brain` ·
`injection-status`

One envelope for all of them: `{ ok: true, value }` or
`{ ok: false, error: { code, message } }`.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test        # builds, then runs the test suite
npm run watch   # rebuilds both halves on change
```

A change in `client/client.js` needs the web assets rebuilt and the page
refreshed; a change in `lib/index.js` needs `dsh web` restarted.

`npm run icon` re-renders the marketplace tile from `assets/logo.svg`;
`npm run screenshot` re-renders the store screenshots from the real panel.

## Documentation

- [docs/DETAIL.md](docs/DETAIL.md) — the user-facing page (中文版: [docs/DETAIL.zh.md](docs/DETAIL.zh.md))
- [docs/architecture.md](docs/architecture.md) — how the two halves fit together
- [docs/publish.md](docs/publish.md) — the release runbook

## Roadmap

- **M0 (done)**: brain directory + git, SQLite index, session binding, forced
  injection, write guard, injection ledger, sidebar panel, composer pill.
- **M1 (done)**: two-channel injection (a prompt section and a required runtime
  context), a source watermark, and a watcher that reports a takeover.
- **M2 (done)**: hippocampus — memory cards on disk, a `propose_memory` tool, a
  human approval queue, a `recall_memory` tool, and a provenance rule the
  model cannot forge.
- **M3 (done)**: dreaming — a deterministic forgetting pass that runs in its
  own worktree, takes stale memories out of the projection, and proposes
  merges, compressions and new names for the rest. The brain dreams by
  itself: every night, and whenever a bound conversation is compacted. A
  second layer can ask a model about the pairs the rules could not place;
  the model proposes, a human decides.
- **M4**: activation — when the model should go looking, and what a projection
  looks like.

## License

MIT
