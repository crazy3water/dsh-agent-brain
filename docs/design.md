# Target design

The shipped plugin (v0.1) is the **cortex**: one identity file, a session
binding, a forced injection, a guard that keeps the model away from it. This
document describes where the brain goes from here — the hippocampus, the
approval queue, dreaming — and, just as importantly, **where this product is
not trying to go**.

For what the code does today, see [architecture.md](architecture.md).

## Contents

- [Positioning](#positioning)
- [What we copy, what we change, what we do not compete on](#what-we-copy-what-we-change-what-we-do-not-compete-on)
- [Decisions](#decisions)
- [Target layout](#target-layout)
- [Three budgets](#three-budgets)
- [Memory cards](#memory-cards)
- [The write contract](#the-write-contract)
- [The approval queue](#the-approval-queue)
- [Recall](#recall)
- [Dreaming](#dreaming)
- [Provenance](#provenance)
- [Governance](#governance)
- [Roadmap](#roadmap)
- [Non-goals](#non-goals)

---

## Positioning

> **A git-backed brain for DSH sessions — a Letta-style memory hierarchy with a
> human-owned constitution, a model-proposed hippocampus, and clickable
> provenance.**

`dsh-agent-brain` is a **memory substrate for conversations**. It is not an
agent, not a runtime, and not a chat product. It attaches to sessions that
already exist and gives them continuity that survives the session, the plugin,
and the machine.

### The gap we occupy

| | OpenClaw / Hermes style | Letta | dsh-agent-brain |
|---|---|---|---|
| Carrier | one `MEMORY.md` + `USER.md`, bound to an agent home | git-backed files inside an agent's own runtime | git-backed directory, bound to a **session** |
| Always injected | the whole file, frozen at session start | the files at the memory root | a **budgeted projection**: identity + index |
| Retrieval | keyword search over raw sessions (Hermes: SQLite FTS5) | the agent reads files with its own tools | the model asks, via a tool, for named cards |
| Consolidation | in-session nudges | background dreaming, git worktrees | background dreaming, at compaction and at night |
| Who may write | the agent | the agent | **humans** for the cortex, **model proposes** for the hippocampus |
| Provenance | none | git history of the files | git history **plus source coordinates** per card |
| Approval | optional flag | in-product memory-block approvals | first-class queue page, batch approve/reject |

Everything in the middle column is either unavailable in DSH or unavailable in
the other products. That is the space we occupy.

### Four differences that are not feature checklists

**1. We do not build an agent.** Letta ships its own runtime, tool set, API
and deployment. Its memory grows out of that runtime, so the wheel does not
transfer. We attach to sessions that already run.

**2. The trust model is inverted.** Letta's docs put it plainly: *"The agent
decides where the lesson belongs and commits the update."* Hermes is the same,
with `write_approval` as an optional switch. **Both make the agent the owner
of its own memory.** We make the agent the **custodian**: the constitution is
human-written and model-read-only; the hippocampus only receives proposals,
and a human approves them. This is a governance choice, not a feature — it is
what makes the brain usable where identity and retention are regulated.

**3. The brain is an attachable property of a session, not of an agent.** In
Letta, memory is part of the agent's state: one agent, one memory repository.
Here, a brain is a directory that any session can be bound to. Two sessions
can share one brain; one session can move to another brain; several brains can
coexist on one machine. This shape comes from DSH's session model, not from
anyone else's design.

**4. Provenance is a coordinate, not just a diff.** A git history answers
"when did this file change and who changed it". It does not answer "which
sentence of which conversation did this memory come from". Every card in the
hippocampus carries its origin: session id, message range, timestamp — and the
UI walks back to the original words.

### Inspiration and attribution

The memory hierarchy, the root-file/subdirectory split, keyword-first
retrieval, background dreaming and a token-budget audit are all established
shapes: [Letta's MemFS](https://docs.letta.com/concepts/memfs) (git-backed
memory filesystem, dreaming via git worktrees, `/doctor` for token audit) and
[Hermes' persistent memory](https://hermesagent.com/docs/user-guide/features/memory)
(two bounded files, frozen snapshot, FTS5 session search). We reuse the
validated shapes and change the trust model, the attachment model and the
provenance model.

---

## Decisions

| # | Decision | Consequence |
|---|---|---|
| D1 | The always-on layer is **two files** | `IDENTITY.md` (human, model read-only) and `INDEX.md` (projection, machine-generated) |
| D2 | Memory cards are **files** | readable, diffable, git-native; SQLite stays an index, never the source of truth |
| D3 | The model writes **proposals**; humans approve | a button switches to direct writes, but the default is a queue |
| D4 | Dreaming runs at **compaction** and **at night** | two triggers, matching Letta's "after N steps / on compaction" plus a nightly sweep |
| A | `INDEX.md` is a **projection**, not a source | aliases and state live on the card; the index is rebuilt, never hand-maintained |
| B | The write contract is enforced by a **tool schema** | missing fields are rejected at write time, not apologised for later |

D3 also settles the permission split that the two products above leave
optional: the model may *ask* to remember, never to *decide* that it has.

---

## Target layout

```text
~/.agents/brain/<brain-id>/
  brain.json                 ← metadata for the plugin index
  IDENTITY.md                ← human-written constitution. Injected every turn.
  INDEX.md                   ← generated projection: the always-on clue list
  memory/
    decisions/
      MEMORY.md              ← category index. NOT injected; read on demand.
      2026-06-npm-package-name.md
    preferences/
      MEMORY.md
    lessons/
      MEMORY.md
  proposals/
    2026-12-22-proposal.md   ← model-written, awaiting approval
  .git/
```

- `IDENTITY.md` — who this brain is, how it behaves, what it refuses. Human
  only. The model reads it; the guard refuses model writes to it.
- `INDEX.md` — one line per warm/cold card: category, timestamp, title,
  aliases. Regenerated from card metadata. This is what the model sees every
  turn, and what it matches against.
- `memory/<category>/` — the cards themselves. Never injected as a whole; read
  through the retrieval tool, or by following a path that the index hints at.
- `proposals/` — the write queue. Nothing here is memory until a human
  approves it.

## Three budgets

The 8 KiB limit is **not** a storage limit, and treating it as one is the
mistake that produces "we have to forget things".

| Budget | What it covers | Limit |
|---|---|---|
| Injection | what is sent to the model every turn | 8 KiB today, configurable, sized as a fraction of the model's context window |
| Index | the clue list in `INDEX.md` | a few KiB, regenerated |
| Storage | the cards, the proposals, the git history | unbounded (disk) |

When the injection budget is full, the fix is to **demote**, not delete: a
card moves out of the always-on projection and stays on disk, reachable
through the index or through a full-text fallback over the archive. The same
split is what Letta does (root files in context, subdirectories out of it) and
what Hermes does (bounded always-on files, unbounded session database).

## Memory cards

A card is a Markdown file with a small, fixed header:

```yaml
---
id: 2026-06-npm-package-name
type: decision          # decision | preference | lesson
title: The npm package is dsh-agent-brain
aliases: [npm, package name, publishing, dsh-agent-brain]
source: { session: s-2026-06-22, messages: [41, 47], at: 2026-06-22T10:03:00+08:00 }
verification: "npm view dsh-agent-brain → 0.1.0"
state: warm             # hot | warm | cold
last_recalled_at: 2026-12-20
---
```

Two fields carry most of the weight:

- **`aliases`** — how the memory will be *asked for*, not what it is about.
  The first-layer clue list matches literally, so an entry that says
  "packaging" and is never called "npm" will never be found.
- **`verification`** — how to check that the memory is still true today. A
  memory without a way to be checked decays into folklore.

`state` moves with usage: `hot` (recalled recently) keeps a full line in the
projection, `warm` keeps one line and a one-sentence summary of the body,
`cold` is reduced to a single clue line. **Bodies are never destroyed.** A
card's body, its git history and its source coordinate outlive every state
transition; "forgetting" here means *unreachable from the projection*, not
*deleted*.

## The write contract

Proposals are written through one tool, `propose_memory`, not through generic
file writes. The tool's schema is the contract:

| Field | Required | Why |
|---|---|---|
| `type` | yes | `decision` / `preference` / `lesson` — decides the card's home |
| `title` | yes | the one-line form used in the projection |
| `aliases` | yes, 2–3 | the future questions that should find it |
| `body` | yes | the content; the summary is not the memory |
| `source` | yes | session id, message range, timestamp |
| `verification` | yes | how to check it still holds |
| `rationale` | yes | why the model thinks this is worth remembering |

A missing field is an error, not a warning. Generic `write` / `edit` calls
that target a brain directory are refused by the guard, and the refusal
explains the way out: propose it instead.

The model is also told, in the injected layer, that memory is **proposed, not
granted** — so it does not need to be told again at recall time.

## The approval queue

```text
proposed ──approve──▶ approved ──▶ indexed ──▶ (card lives in memory/, index rebuilt)
    │
    ├──reject──▶ rejected ──▶ kept in proposals/ as history, with the reason
    └──edit────▶ proposed (human edits the card before approving)
```

The page shows, per proposal: the card header, the body, the model's
rationale, and the source — with the original message range one click away.
Approval is batchable; rejection records a reason so the model can learn what
the user does not want remembered.

Switching the mode from *propose* to *direct write* is a button in the plugin
panel and a per-brain setting. Direct writes still go through the same
contract and still leave a git commit — only the human gate disappears.

## Recall

Recall is a **tool call by the model**, not a host-side pre-check. The reasons
are deliberate:

- only the model knows what it is about to need;
- a host-side pre-check pays on every turn and tends to stuff the prompt with
  guesses that create false associations;
- a tool result enters the conversation record, so a recalled memory stays
  visible for the rest of the session, while the prompt prefix stays
  byte-identical and the provider's KV cache survives.

`search_memory(type?, aliases?, keywords?)` matches literally against the
projection first, then against card bodies as a fallback, and returns the
card body, its aliases and its source coordinates in one response — the model
never has to make a second hop to learn the details.

A full-text fallback over the raw archive (the cards, the proposals and the
session journal) stays available for the case where the index genuinely does
not contain the answer. "Not in the index" must not mean "lost".

## Dreaming

Dreaming is the background consolidation pass. Two triggers:

- **on compaction** — the context was just compressed, so the session is
  about to lose its details;
- **at night** — a scheduled sweep over the day's material.

It runs isolated from the main session (Letta runs memory subagents in a git
**worktree**; we copy that) so it can never block or corrupt a live turn.
Its work, in priority order:

1. **add aliases** — the fix for the real retrieval failure (an entry that
   exists but is never matched);
2. **resolve conflicts** — a new memory contradicting an old one;
3. **re-read the source** — pull the original words back through the source
   coordinate and re-derive the summary, instead of summarising a summary;
4. **compress warm cards** — body down to one sentence, pointer kept;
5. **demote cold cards** — one clue line in the projection.

What dreaming never does: delete a body, delete git history, or write to
`IDENTITY.md`. Body-level changes are proposals like any other; index-level
changes (state, aliases) are applied directly, because the index is a
projection.

## Provenance

- **Git** per brain: every approval, rejection, promotion and state change is
  a commit, with the author recorded (human or `dreaming`).
- **Source coordinates** on every card: session id, message range, timestamp.
  The UI resolves them back to the original conversation.
- **The ledger** (SQLite) stays the operational index: brains, bindings,
  approvals, injections, guard refusals.

## Governance

- The cortex is human-owned. `write`, `edit` and `apply_patch` are refused
  inside a brain directory, and the refusal names the sanctioned path.
  *(Known gap: `bash` is not covered by the guard. The gap is closed by
  narrowing the sandbox, not by pretending the guard covers it.)*
- The hippocampus is model-proposed and human-approved by default.
- A token audit — the equivalent of Letta's `/doctor` — reports what each
  line of the projection costs, what is duplicated, and which cards have not
  been recalled in a long time. Following Hermes, the usage percentage is also
  shown in the injected header, so the model can see the budget it has left.

## Roadmap

| Milestone | Scope | Done when |
|---|---|---|
| **M1** | Dual-channel injection (prompt section + required context), takeover detection | a session whose identity is replaced elsewhere is detected and reported |
| **M2** | Hippocampus: card format, `propose_memory`, approval page, provenance view | a proposal can be written, reviewed, approved, indexed, and traced to its source message |
| **M3** | Dreaming: compaction trigger, nightly trigger, isolated worktree | a nightly pass proposes aliases, resolves a conflict and demotes a cold card, without touching the live session |
| **M4** | Activation policy: when the model should look, and what the projection shows | a recall happens on a question that the projection's clues actually answer |

## Non-goals

- Not an agent, not a runtime, not a model.
- Not a vector database. Keyword-first retrieval; semantic search is a later,
  optional layer.
- Not a replacement for the session journal — the journal stays the raw
  material; the brain is the curated part.
- Not a place for bulk data. Cards carry summaries and pointers; large
  artefacts stay where they belong.
- Not autonomous. A brain that changes itself without a human in the loop is
  a different product, with different risks.
