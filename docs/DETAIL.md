# Agent Brain

**A brain you own.** The identity of an agent lives in a file on your disk, is
injected into the system prompt of every session bound to it, and cannot be
rewritten by the model.

![Agent Brain icon](../assets/icon-180.png)

## What it does

| | |
|---|---|
| **A brain is a directory** | Each brain is `~/.agents/brain/<id>/` — a `BRAIN.md` you write, a `brain.json` with the metadata, a `.gitignore`, and its own git history. Copying the directory copies the brain. |
| **The injection is forced** | A session bound to a brain carries that brain's `BRAIN.md` as a system-prompt section from its first turn on. It does not depend on a prompt asking for it. |
| **Two channels** | The brain also arrives as a required runtime context, so a persona preset that replaces every prompt section cannot take the brain away. The two channels carry different moments: the section the brain as it was at session start, the context the brain as it is now. |
| **A takeover is reported** | If the brain stops reaching the prompt, the ledger says so — `inject.takeover` — instead of the session quietly running without it. |
| **The head is frozen, the tail is live** | The system-prompt copy is read once at session start and never moves, so the provider's cached prefix survives. An edit to the file reaches the running session on its next turn through the runtime context, which is re-rendered on every turn. |
| **Every save is a commit** | Saving `BRAIN.md` writes the file and records a git commit, so what changed and when stays readable. |
| **The model cannot rewrite it** | `write`, `edit` and `apply_patch` are refused when they target a brain directory, and the refusal is written to the ledger. |
| **One brain per session** | A session keeps the identity it started with. Unbind in the panel, then start a new session. |
| **A ledger you can read** | Creations, edits, bindings, injections and blocked writes are all ledger entries, listed in the panel. |
| **Memories are proposals first** | The model may propose a memory with `propose_memory`; it can never write one. A human approves it in the panel, and only then does it become a memory. |
| **Every memory says where it came from** | Session, message range and timestamp are written by the host — the model is not allowed to cite itself. |
| **The prompt carries the index, not the bodies** | One line per memory, hottest first. The model fetches what it needs with `recall_memory`; a memory that gets used goes hot. |

## How to use it

1. Open the right sidebar and switch to the **大脑** (Brain) tab.
2. Press **新建大脑** (New brain), give it a name and a one-line description.
   The plugin creates the directory, writes a template `BRAIN.md` and makes the
   first git commit.
3. Edit `BRAIN.md` in the panel — identity, rules, preferences, taboos — and
   press **保存** (Save).
4. Press **用此大脑新建会话** (Start a session with this brain).
5. From the next turn on, the session carries that brain. The pill under the
   composer shows which brain the current session is bound to; the button in
   the session header opens the manager.

Two things in the panel are worth reading twice, because both were answers to
the same question — *what is this, and how do I get out of it*:

- The **Sessions** block names every session that carries a brain by its
  title, not by its id, and offers *Open session* and *Unbind* next to it. A
  brain card only grows its own *Bound* / *Unbind this session* buttons when
  this session is the one bound to it.
- The **Ledger** block says where the trail is kept and how much of it is on
  screen, and exports the whole thing as one JSONL file per month.

![The brain manager panel](../assets/screenshot-library.png)

`BRAIN.md` is edited in place, in the same panel:

![The BRAIN.md editor](../assets/screenshot-editor.png)

What the bound session actually receives is the identity block, added to the
system prompt:

![The injected identity block](../assets/screenshot-injection.png)

## The injected block

```
<brain-identity>
The brain bound to this session: {name} (brain id: {id}).
The content below is the identity and the rules of this brain; it is a standing instruction for this session.
It is maintained by a human, never by you. This is the brain as it stood when the session began; when the human changes the file, the newer version is delivered to you and replaces this text.
The same rule holds for the memories: approved is not in force. A memory a human approves during this session becomes standing knowledge in the next session, not in this one.
--- BEGIN BRAIN ---
{BRAIN.md contents}
--- END BRAIN ---
</brain-identity>
```

There is no timestamp and no session id in it, so two sessions bound to the
same brain produce byte-identical prefixes and the provider's prompt cache
survives. `interpolate: false`, so `{{...}}` inside `BRAIN.md` is safe.

## The update block

When the human edits `BRAIN.md` while a session is running, the head keeps
the text above — a moving head would cost the session its cached prefix — and
the runtime context carries the new version instead:

```
<brain-update>
The brain file of this session changed: the human owner of "{name}" (brain id: {id}) edited {path} at {timestamp}.
The text below is the new content of the brain file. It replaces the brain text that was injected at the start of this session: where the two differ, this one is the one to follow.
--- BEGIN BRAIN ---
{BRAIN.md contents}
--- END BRAIN ---
</brain-update>
```

The runtime context is rendered fresh on every turn, and a snapshot that
differs from the previous one is appended to the conversation, so the model
reads the new brain in the turn after the edit. A file that is emptied or
deleted says so instead of carrying an empty body, and the ledger records the
change as `inject.updated`.

The panel says the same thing about the same event: the injection list shows
the time of the change, next to the session it happened to. The prompt still
holds the text the session started with; the context holds the newer one.

## Memories

A brain is not only rules; it is also what it has learned. Inside the brain
directory:

```text
INDEX.md      the index of the memories — rebuilt automatically, never by hand
memory/       the memories a human approved
proposals/    the memories the model proposed, waiting for a decision
```

When the model believes something is worth keeping — a decision that was
made, a preference the user stated, a lesson learned the hard way — it calls
`propose_memory`. The proposal is written to `proposals/` and waits. The panel
shows it with everything needed to rule on it: what it says, how to check it,
why it is worth keeping, and the session it came from. Approving moves it to
`memory/`; discarding keeps it in `proposals/` with your reason attached.

The prompt carries the **index** — one line per memory, the hottest first —
and `recall_memory` fetches the body. Nothing is fetched that the model did
not ask for, and every fetch is recorded.

Two things about a memory are worth reading carefully in the panel:

- **Where it came from.** Every memory says whether the conversation it was
  taken from is still on this machine. When it is not, the panel says so in
  plain words: the memory itself is intact, but the original words cannot be
  quoted any more. A memory whose origin cannot be checked at all is marked
  *unknown* rather than accused.
- **Whether it is in force.** A human can approve a memory in the middle of a
  conversation. The memory is real from that moment on, but the session did
  not start with it — so it is not part of what the model was given when the
  session began. It becomes standing knowledge in the next session, and the
  recall tells the model which of the two it is looking at.

### Moving a brain

A brain is a directory: the identity file, the memory cards, the index and the
git history that explains how the cards got that way. So it travels.

The panel has the other half of that story. **Scan this machine** reports the
brains that are on disk but not registered — a brain copied by hand used to
exist in a directory and nowhere else — and registers them on request;
**Export** writes one `.tar.gz` with the history included; **Import** brings
one back, checks that it really is a brain, and registers it. An import never
overwrites a brain that is already there.

## Dreaming

A brain that only grows is a landfill, so the panel has a **Dream** button.
Press it and the brain first says what it *would* do — nothing changes yet:

- a memory nobody has used for a long time leaves the projection (it stays on
  disk, and in git, so it can be brought back);
- two memories that say the same thing are proposed for a merge;
- a memory too long for a prompt is proposed for compression;
- a memory the model could not ask for by name is proposed a new name.

Only the forgetting happens on its own. Everything else waits in the same
approval queue as the model's own proposals, because a brain may forget
without asking, but it may not rewrite what it knows without asking.

The dream runs in its own worktree and lands on the live brain as one commit,
so a session reading the brain never catches it half-dreamed.

You do not have to press the button. The brain also dreams **every night**
(three o'clock by default) and whenever a conversation of yours grows long
enough to be compacted. Those dreams open no session and do not show up in
your session list. The rules themselves are free; if you switch on the
optional second layer, that part costs tokens (see below). If you would
rather the brain only forgot when you tell it to, set `dreamNightly: false`
and `dreamOnCompaction: false` in the plugin configuration.

### The optional second layer

The rules can count — the clock, the length of a body, the words two memories
share — but they cannot know that two memories with different titles are the
same fact. The second layer asks a model about exactly those pairs:

```yaml
dreamConsolidate: true       # ask the model
dreamModel: 'your-model-id'  # which model — without it, nothing happens
dreamProvider: 'your-route'  # which provider (optional)
dreamMaxPairs: 8             # how many pairs at a time
```

The model **proposes**; a human still decides. Every answer it gives lands
in the same approval queue as everything else, and the memory it is about is
not touched until you keep it. The answer is checked before it is believed —
a proposal about a card that was not on the table is dropped. If the model
cannot be reached, the rules dream alone.

A merge is checked against the two cards it claims to merge: it has to keep
the facts of both, it may not state a fact that neither card mentions, and it
may not quietly grow into a different memory. A proposal that fails is
rejected with the reason, next to the ones the model wrote.

## Where your data lives

| Thing | Where |
|---|---|
| Brain assets | `~/.agents/brain/<id>/` — override with `DSH_AGENTS_HOME` |
| SQLite library | `$DSH_HOME/storages/brain/brain.db` — override with `DSH_HOME` or a `databasePath` option |
| Exported archives | `~/.agents/brain-exports/<id>-<time>.tar.gz` — the panel can write them anywhere you name |
| Exported ledger | `$DSH_HOME/storages/brain/ledger/YYYY-MM.jsonl` — one file per month, written when you press *Export the ledger* |

The SQLite file is only an index: who exists, which session is bound to which
brain, what happened. The brain itself is the directory, so the assets survive
a lost session, a moved profile or a new machine.

The ledger is the one thing that grows forever, so the panel shows the newest
records and tells you how many there are behind them, and the export writes
the whole trail out as one JSONL file per month — a file you can read, grep
and archive without opening a database.

## Limits worth knowing

- **The guard does not cover `bash`.** A model with shell access can still
  reach a brain directory through the shell. That gap is closed by narrowing
  the sandbox, not by pretending the guard covers it.
- **The head of the prompt is frozen.** An edit to `BRAIN.md` made during a
  session does not move the system prompt — that would cost the session its
  cached prefix. It reaches the model through the runtime context instead, on
  the next turn, as an update block that says it replaces the injected text.
- **A session has one brain.** Switching brains mid-session would give the
  conversation two identities, so the binding is changed by starting a new
  session.
- **`BRAIN.md` has a size ceiling.** An oversized file is refused on save
  rather than silently shortened — a brain you did not write is not a brain.
- **A memory needs two aliases.** One way to ask for a memory is not a way to
  find it, so a proposal without two different asking words is refused.
- **The ledger is an index of decisions, not a transcript.** It records what
  was injected, edited, bound, proposed, approved or blocked; it does not keep
  the conversation.
- **A moved brain has to be registered.** The directory travels; the ledger of
  known brains does not. The panel's scan is how a copied brain comes back into
  the list.
- **An export is a copy, not a link.** Importing the same archive twice gives
  two brains; an import never overwrites one that already exists.
- **A complete prompt section wins.** When another plugin puts a *complete*
  section in front of the model, the brain's own section is replaced. The
  plugin reports this — the panel shows the session as *not carrying* its
  brain, and the ledger records a takeover — but it cannot restore the section
  against a plugin that owns the whole prompt. The sweep repairs what this
  plugin owns; it does not fight over the prompt.

## When the brain does not arrive

The panel shows, per session, whether the brain is reaching the model right
now. It is a separate question from "is this session bound to a brain", and
the answers differ in two ways that used to be invisible:

| What happened | What the panel says |
|---|---|
| The plugin loaded after the session started | the brain is put back automatically, and the ledger records `inject.repaired` |
| The brain could not be installed | *not carrying* — the installation failed, and the ledger records `inject.absent` |
| Another plugin took the prompt section | *not carrying* — a takeover, and the ledger records `inject.takeover` |
| The session stopped carrying the runtime context | *not carrying* — the context channel died |
| The session is simply not running | *not carrying* — there is nothing to send to a model |

The live picture lives in the host process, so it describes the machine as it
is now. The ledger describes what happened, and survives a restart.

## Read more

- [README.md](../README.md) — installation, the UI and the full behaviour list.
- [architecture.md](architecture.md) — how the host and browser halves talk, and
  why the injected prefix stays byte-identical.

## License

MIT.
