# Architecture

How the brain lives inside the DeepSeek Harness: which half owns what, where
the bytes end up, how a session acquires an identity, and why the injected
prefix stays byte-identical. For installation and daily use, see the
[README](../README.md).

> This document describes what the plugin does **today** — the cortex: one
> identity file, one binding, one forced injection, one guard. The target
> shape (hippocampus, approval queue, dreaming) is specified in
> [design.md](design.md).

## Contents

- [Design goals](#design-goals)
- [The two halves](#the-two-halves)
- [Storage split — files versus SQLite](#storage-split--files-versus-sqlite)
- [The injection lifecycle](#the-injection-lifecycle)
- [Byte stability](#byte-stability)
- [The guard](#the-guard)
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
| The manager | right sidebar tab | create a brain, edit `BRAIN.md`, start a session with it, read the ledger |
| The pill | composer dock | the brain the current session is bound to, next to the harness' own usage pills |
| The button | session header utilities | the shortest way from a conversation to its manager |

The panel body is wrapped in an error boundary: a render error shows up on
screen instead of leaving the sidebar pane blank.

## Storage split — files versus SQLite

Two places, one owner each.

```
~/.agents/brain/<brain-id>/
├── BRAIN.md     the identity, the rules, the preferences, the taboos
├── brain.json   the metadata the library indexes
├── .gitignore   render products stay out of the history
└── .git/        the brain's own history
```

| Thing | Owner | Path |
| --- | --- | --- |
| Identity and rules | the human | `~/.agents/brain/<id>/BRAIN.md` |
| Metadata | the plugin | `~/.agents/brain/<id>/brain.json` |
| History | git | `~/.agents/brain/<id>/.git/` |
| Index of brains, bindings, audit | SQLite | `$DSH_HOME/storages/brain/brain.db` |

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

The `detail` column carries JSON — the byte count of an injection, the tool
and the path of a blocked write.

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

**4. Next session.** Because the text was frozen, editing `BRAIN.md` during a
session cannot change that session. The next session bound to the same brain
reads the file that is on disk now and freezes that. This is the same property
that makes the prefix byte-stable, seen from the other side.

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

Both channels carry the same frozen text, so the brain is paid for twice per
turn. That price is deliberate: a brain that arrives through one channel while
the other is taken is still a brain, and a brain that arrives through neither
is no longer an agent.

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
它由人维护；修改它需要新建会话才会生效。
--- BEGIN BRAIN ---
{BRAIN.md contents}
--- END BRAIN ---
</brain-identity>
```

The wrapper is plain text with explicit end markers because the file is
user-written: it may contain anything, including the marker text itself.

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

## The IPC surface

Every route is a `POST` under `/api/dsh-agent-brain/`, with a JSON body and the same
envelope:

```jsonc
{ "ok": true,  "value": { /* … */ } }
{ "ok": false, "error": { "code": "brain/not-found", "message": "…" } }
```

| Route | Body | Value |
| --- | --- | --- |
| `state` | — | `{ enabled, brains, bindings, audit }` — counters |
| `list-brains` | — | `{ brains }` — newest first |
| `create-brain` | `{ name, description? }` | `{ brain }` |
| `get-brain` | `{ id }` | `{ brain }` — including the current `content` |
| `update-brain-file` | `{ id, content }` | `{ brain }` — the file was written and committed |
| `bind-session` | `{ sessionId, brainId }` | `{ binding }` |
| `unbind-session` | `{ sessionId }` | `{ removed }` |
| `session-binding` | `{ sessionId }` | `{ binding, brain }` — both `null` when unbound |
| `audit` | `{ brainId?, sessionId?, limit? }` | `{ entries }` — newest first |
| `client-log` | `{ where, detail, level? }` | `{ logged }` |

Error codes are stable strings: `dsh-agent-brain/bad-json`, `dsh-agent-brain/bad-request`,
`brain/not-found`, `brain/exists`, `brain/bad-name`, `brain/too-large`,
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
│   ├── library.ts        what a brain is: directory, git, binding rules
│   ├── brains.ts         the asset directory: create, read, write, commit
│   ├── inject.ts         the injection and the guard
│   ├── takeover.ts       the channel watcher: notices when the brain is taken away
│   ├── ipc.ts            the /api/dsh-agent-brain/* routes and the envelope
│   └── paths.ts          $DSH_HOME / $DSH_AGENTS_HOME resolution
├── client/               the browser half
│   ├── index.tsx         register the sidebar tab, the composer pill, the header button
│   ├── panel.tsx         the brain manager panel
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
