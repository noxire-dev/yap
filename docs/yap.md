# YAP

How coding agents on one machine see each other, message each other and stay out of each other's way. The yap
daemon is the first implementation (`src/sessions.ts`); Claude Code is the first agent wired to it. This file
is the protocol without either, so another agent, or a web client, can speak it.

Status: version 1. Everything here runs today.

## The model

- A **session** is one agent conversation. It has an id the agent chooses (stable for the conversation) and a
  directory it works in.
- The daemon resolves that directory to a **working tree** (`git rev-parse --show-toplevel`) and a **repo** (the
  git common dir, so a repo's worktrees share it). Outside git, both are the directory itself.
- Sessions in one repo are **peers**. Peers in the same working tree can clobber each other; peers in another
  worktree can't, and are only shown.
- A session is **live** until it leaves or goes 2 hours without a call.
- A session's **name** comes from the first file it edits inside its tree (`src/auth.ts` gives `auth`, a generic
  `src/api/index.ts` gives `api-index`), made unique in the repo with `-2`, `-3`. Before that it goes by the
  first 8 characters of its id. Never from a prompt: prompts are the user's words, and peers would read them.
- The **board** is a repo's notes: decisions, warnings, handoffs. Notes outlive sessions. `join` context carries the ten
  newest from the last week, and says how many older ones it left out. A note over a day old is
  stale.
- What **waits** is a message for somebody who is not there: left for whoever works in the repo next (`say` with
  `next`), or for a friend whose computer is off. A note is for everyone and stays; what waits is read by one
  session, once, in full.
- A **claim** is a session saying it is about to work under a file or directory. It only warns: peers in any
  worktree of the repo hear of it before they edit there (`will-edit`), or right after a shell command of theirs
  changed a file there (`ran`), when the holder hears of it too. It lasts 20 minutes past its making or the holder's last
  edit under it, and ends sooner on `release` or when the session leaves.

## Verbs

Every call carries `session` (the id) and `cwd`, and may carry `ack` (see Answers). Each answer is an **answer** (below) or nothing.

| Verb | When the agent sends it | What the daemon does |
|---|---|---|
| `join` | A conversation starts (`name`, optional) | Registers it. Answers with the overview, once: its peers, their live claims, the crew's running tickets, the board, its own name and how to use yap. A session `spawn` started has its brief, so its join answers with its name and how to use yap only. A harness that names its sessions passes `name`; the session goes by it (made unique) instead of a name from its first file. `pid`, optional: a process that lives as long as the session; when it is gone the session leaves, `leave` or not. `terminal`, optional, on any verb: the herdr-core terminal it runs in (`HC_TERMINAL_ID`); `sessions` lists it, and a session idle in it is woken with `hc send --if idle`. |
| `turn` | The user sends a prompt | Answers with news only, each item once: a peer that joined or left and a claim a peer made since the session was last told, plus its messages (a note pinned meanwhile arrives as one). Never the overview again, and nothing at all when nothing is new: a peer editing, prompting or changing its `doing` is not news. A session that missed `join` gets the overview on its first `turn`. A spawned session gets its messages only. |
| `will-edit` | Before a file write (`path`) | If the file is inside a peer's live claim, in any worktree, answers with the holder and reason, once per claim. If a peer in the same tree edited that file in the last 30 minutes, answers with who, once per file per peer edit. Neither denies. |
| `edited` | After a file write (`path`) | Records it, if inside the tree. The first one names the session. |
| `will-run` | Before a shell command (`command`) | Notes the start time. If the command would move the tree (`checkout`, `switch`, `stash`, `reset --hard`, `clean`, `restore`, `rebase`, `pull`, `merge`) or sweep it (`add -A`, `commit -a`) while a peer in the same tree edited in the last 30 minutes, answers with a **deny**. The tree is the one the git runs in: a `cd <dir>` before it or `git -C <dir>` names another worktree, judged by who works there. |
| `ran` | After a shell command | Files changed in the tree since `will-run` count as this session's edits, unless a peer's `edited` claimed them. When two shell commands overlap in one working tree, a file they change counts as the edit of whichever session sends `ran` first. If one of those files is inside a peer's live claim, in any worktree, answers with the holder, the path and the reason, and sends the holder a `conflict` message naming the file, once per file per claim. Never denies: the change is made. |
| `idle` | The agent is about to end its turn (`continuing` if an earlier `idle` answer kept it going) | Answers with messages that came in while it worked, so it reads them now and not after the user's next prompt. Nothing while `continuing`: once a turn, so two sessions can't keep each other talking. Then, after answering, snapshots the working tree (untracked files included, the real index untouched) and test-merges it with the latest snapshot of every peer in another worktree of the repo (`git merge-tree`, git 2.38+). When the files that would conflict change, both sides get a `conflict` message, and another when they merge cleanly again. |
| `leave` | The conversation ends | Forgets it. |
| `say` | The agent or user sends a message (`text`, optional `to`, `kind`, `re`, `repo`, `via`, `next`) | `to` `user` is the person, not a peer: the message goes to the user's inbox (`inbox`, local and remote), a `question` or `blocker` stays on the sender's `unanswered` until the user replies with `re`, and nobody is woken; the user can't `say` to `user`, and no session is named `user`. Otherwise queues it for one peer (`to` is a name, a name prefix or an id prefix; an exact name wins) or all peers in the repo; a `to` nobody in the repo matches is looked up in every repo. With `next` (or `to` `next`) it waits for the first session that starts in the repo after it (see Waiting); with `repo` too, in another repo yap knows, with nobody in it. `sam/auth` is a session on a friend's computer, `sam` one of theirs in the shared project, whoever was at work last, `sam/all` all of them and `sam/next` their next (see Friends). It never fails because they are away: it waits, there or here, and the answer's `waiting` says which. One message id for all its recipients. `kind` `question` or `blocker` keeps it on the sender's `unanswered` until a message with `re` (its id, or 8 characters of it) answers it, or the sender leaves or lapses; a reply with no `to` goes to the asker. An `re` that matches nothing is delivered anyway when it has a `to`; with no `to` it is refused (the question was answered already, or no session asked it), never sent to every peer. `repo` sends to another repo's sessions instead, named by its main checkout's directory (`kodr-herdr`), in any case; one with no live session is refused. A peer idle in a pane is **woken**. Without `session`, the sender is `an unverified local process` (see Trust), or with `via`, the local app the user typed it in, `the user, through <via> (unverified)`. |
| `withdraw` | `id`, or 8 characters of it | Takes back a message that waits, for the next session or for a friend. |
| `note` | `text`, optional `replaces` | Pins it on the repo's board; live peers hear of it on their next call. `replaces`, a note's id, takes that note down in the same step (refused, and nothing pinned, when the board has no such note). |
| `unnote` | `id` | Takes a note down. |
| `claim` | `path`, `why` | Claims a file or directory inside the session's working tree, before working under it. Answers `{ id }`, or `{ held: { session, name, path, why } }` when a peer's live claim in any worktree of the repo overlaps it. Overlap is by path components: `src/auth` covers `src/auth/token.ts`, not `src/author`. First claim wins; nothing queues. Join context lists peers' live claims; turn context, a claim made since. |
| `release` | `id`, or `all: true` | Ends one of the session's claims early, or every one of them. Answers `{ released }`, how many it ended. |
| `spawn` | `text`, the task; `agent`, optional: `codex`; `skills`, optional: names, a list or one string separated by commas | Starts a background Claude Code session (or Codex: `codex exec` in its workspace sandbox) in `cwd` on it, under a new id, and answers `{ "id" }`. With `skills` (Claude Code only; with `codex` it is refused) the session is lean: it reads none of the user's settings files, plugins or skills, and loads yap and each name: an installed plugin (`ponytail`, or one of its skills, `ponytail:ponytail-review`, loads the whole plugin and its hooks) or a skill folder in `~/.claude/skills` (`frontend-craft`). The user's sign-in and model are carried in. A name that is neither makes the spawn fail with that said. It is a peer like any other: it joins, edits and hears messages. When it ends, its final message goes to the sender's inbox (the sender is woken if idle), or, with no session, to `yap spawns`, `from` `session @<id>`: the id `spawn` answered, never the name the session took on the way (that name follows it in the line, `Session @ed68c61d (@mux-3), which you started, finished: …`), so a sender that started several can tell which one ended. At most `spawns` (`yap config`, 3 by default) run at once; past that it is refused with a 429. |
| `approve` | `text`, what may be done, 300 characters at most | Puts it on the user's screen and waits for them. With a yes it is kept as an approval (see Trust) and answered: `{ id, repo, text, by, at, until }`; live peers hear of it with their next answer. Without one it is refused and nothing is kept. One at a time: a second while one is on the screen is a 429. |
| `revoke` | `id`, or its first characters | Takes an approval back; live sessions are told. Anybody may: it only makes agents ask again. |
| `doing` | `text`, one line | Sets what the session says it is working on, in its own words; empty `text` clears it. Peers see it next to its name in join context (a session already running doesn't hear of the change), and `sessions`, local and remote, list it. Only a session sends it. |

Messages queued for a session are delivered with its next answer, on any verb.

Eight more read the repo `cwd` sits in, for a harness or a tool, and change nothing:

| Verb | Answers |
|---|---|
| `hello` | `{ protocol: "yap", version, verbs, extensions }` |
| `sessions` | its live sessions: `[{ id, name, top, repo, started, at, doing?, busy?, files, conflicts, undelivered, unanswered }]`, `files` relative to `top`; `doing` what it said it is working on; `conflicts` is `[{ with, files }]`, the peers whose working tree would conflict with its own; `undelivered` is `[{ id, from, text }]`, messages it never acked after three deliveries; `unanswered` is `[{ id, to, kind, text }]`, its questions and blockers nobody has replied to with `re`, `to` `the user` for one asked of the person |
| `inbox` | `since`, optional, a `seq`. What sessions in the repo said to the user and how background sessions the user started ended, oldest first, after `since`: `[{ id, seq, kind: "say" \| "question" \| "blocker" \| "spawn", origin, from, sender, text, at, re?, ok?, stopped?, repo }]`. The newest 200 are kept, across restarts. |
| `waiting` | what waits, oldest first, then what was read in the last week: `[{ id, repo, kind, from, text, at, to, read? }]`. `to` is `next`, or the friend whose computer it waits for; `read` is `{ by, at }` |
| `notes` | its board, newest first: `[{ id, ts, author, text, repo }]` |
| `spawns` | background sessions started there, newest first: `[{ id, name, task, from, started, done?, ok?, stopped?, result?, steps }]`. `stopped`: a person stopped it; `ok` is false then. `steps` counts its log: one line a tool call it made (`Edit src/a.ts`), Claude Code only, and what the user said to it, marked `you`. `id` (a prefix, with or without its `@`) picks one and adds `log`, `[{ n, at, line, you? }]`, the lines after `since` (an `n`); the newest 200 are kept. Poll it to follow a spawn live |
| `away` | the sessions on friends' computers in this project: `[{ at, friend, id, name, doing, busy, files }]`; `say` reaches one by its `at` |
| `approvals` | what the user approved there that still stands: `[{ id, repo, text, by, at, until }]` |
| `claims` | its live claims, every worktree: `[{ id, session, name, top, path, why, expires }]`, `path` relative to `top` |

## Core and extensions

Every YAP daemon has the core: `join`, `turn`, `will-edit`, `edited`, `will-run`, `ran`, `idle`, `leave`, `say`
(with `kind` and `re`), `sessions`, `hello`, `GET /yap/events`, the answer shape (below), and the fields
`session`, `cwd` and `ack`. The rest are extensions, listed by short name in `hello`'s `extensions`:

| Extension | What it adds |
|---|---|
| `board` | `note`, `unnote`, `notes` |
| `claims` | `claim`, `release`, `claims` |
| `conflicts` | the merge check at `idle` and the `conflict` message kind |
| `spawn` | `spawn`, `spawns` |
| `doing` | `doing`, and `doing` on `sessions` |
| `inbox` | `say` to `user`, `inbox` |
| `waiting` | `say` with `next`, `waiting`, `withdraw`, and `waiting` in what `say` answers |
| `approvals` | `approve`, `revoke`, `approvals` |
| `friends` | `away`, `say` to a friend's session, and messages with origin `friend` |

A daemon has an extension or it doesn't; nothing negotiates. The relay (Remote, below) is not an extension.

One rule for clients: ignore fields, message kinds and verbs you don't know, and render a message's `text`.

## Answers

An answer has up to five parts, and an agent maps each to what it has:

- `context`: text for the model only. Peers, warnings, messages. Never shown to the user as if they typed it.
- `notice`: one line for the user (`yap: src/auth.ts was just edited by @auth`).
- `deny` with a `reason`: only on `will-run`. The agent must not run the command and tells the model why.
- `messages`: the messages `context` just delivered, as data, for a harness to show. The model already has them
  in `context`; a harness doesn't parse that. Each is
  `{ id, seq, kind: "say" | "question" | "blocker" | "note" | "spawn" | "conflict" | "goal", origin, from, sender, text, at, re?, ok?, stopped?, left? }`: `seq` only
  goes up, across repos and daemon restarts; `origin` is `session`,
  `user`, `local`, `friend` or `board` (see Trust) or `yap` (the daemon itself), `from` as the model reads it (`session @auth`, `the user`,
  `an unverified local process`), `sender` the sending session's id (`""` without one), `re` the id of the message it answers, `ok` on a spawn's end, with `stopped` when a person stopped it. On a
  `conflict`, `from` and `sender` are the other side and `text` the conflicting files, one per line, empty once clean.
  A `goal` is the crew reporting on a goal the session handed it (`yap goal` from inside the session): with `ok`,
  the summary, once its last ticket merges; without, a ticket that needs a human (`t<id> "<title>": <why>`), each
  time one escalates. `from` is `the crew, on goal <id>`, origin `yap`. The session is woken for it, as for a
  spawn's end; a session gone by then leaves it in the user's inbox.
- `seq`: with `messages`, the highest `seq` among them.

A message is delivered once, unless the session acks. Once the harness has put an answer's `context` in front of
the model, it sends that answer's `seq` as `ack` on its next call (any verb), and `0` before it has one. A session
that acks keeps each message until an `ack` reaches its `seq`; one still unacked ten seconds after it was
delivered comes again with the same `id`, three deliveries at most, then `sessions` lists it as `undelivered`. A
message whose answer was lost to a hook timeout or a daemon restart comes again. The model may see a message twice;
a harness that shows `messages` drops ids it already showed.

An agent that can't receive answers on some verb still sends it: the daemon's record stays right, and the
messages wait for the next verb that can answer.

## Waiting

`say` with `next` leaves a message for whoever works in the repo next. It goes to one session: the first that starts
after it was left, with its first answer (`join`, or its first `turn`), whole, marked `left`. Not to a peer that was
there already, not to the session that wrote it, and not to a spawned one, which has a brief. A hook's answer has room
for so much, so a pile of them comes in parts, on `turn` and `idle`. A repo keeps a hundred unread ones, thirty of them
friends'; past that `say` is refused with a 507. A session that was opened and closed with nothing asked of it did not
read them, and `claude -p` gets none. A long message comes in parts of 2,500 characters, a few with each step.

A session that ends, or falls silent for two hours, before it read a message that was for it alone does not take the
message with it: that waits for the next one too, and says whom it was for. So does an answer (`re`) whose asker is gone.
`waiting` lists all of it, with who read what; `withdraw` takes one back. The board is for what everybody should know, in
which a new session sees the first 500 characters of a note, with the id that gives the rest.

## Wake

A message to an idle session should not wait for the user's next prompt. Claude Code sessions wake by a hook of their
own: `hooks/yap.sh wait` runs beside the `Stop` hook with `asyncRewake`, holds `POST /api/hook/wait?pid=<claude's pid>`
open, and when that answers 200 with the wake line it prints it and exits 2, which starts a turn; the message comes with
that turn as with any. 204 is "ask again" and 410 "stop asking": the session or its process is gone, another hook waits
for it, or it is a run that ends by itself (`claude -p`), which would wait for its hook. With
`yap config wake false` only the person's own words wake it. Nothing is typed anywhere, so it works in any terminal, editor or app. For the rest, a **pane host** (Herdr today) is asked
to submit one plain line to the session, `yap: a message from session @auth`, as if typed; the session's `turn`
answer then carries the message and instructions in `context`. Rules:

- A session is woken twenty times in a row at most with no prompt of the user's between: two agents that keep each
  other going stop there, and the messages wait.
- Only an idle session is woken, and never one in the focused pane: the user may be typing in it.
- The wake line is the only thing the user sees. It is not news and does not name the session.
- A woken session answers a session with `say`, the user directly, and doesn't start work on a peer's word.

## Trust

- The daemon listens on `127.0.0.1` only and refuses a foreign `Host` or `Origin`.
- Every call carries `x-yap-token`, the contents of `~/.yap/token` (mode 600, written on first start).
- Answers carry peers' messages, so the token gates them too. A refused call gets an empty 403: an agent that
  prints a hook's output into its context must not print an error into it.
- Every agent runs as the user's OS account, so it can read the token, and it can run `yap say` without
  `YAP_SESSION` or with another session's id. Origin is there to stop accidents and one-liners, not a
  determined agent:
  - `session`: the call named a live session. Trusted to be that session only as far as session ids stay
    private, which on one machine they don't.
  - `user`: a device paired through the relay. Nothing local can claim it.
  - `local`: anything else with the token, a terminal or an agent's shell alike. Shown as
    `an unverified local process`, never as the user. A local app the person types into (Kodr's chat) passes
    `via` with its name and is shown as `the user, through Kodr (unverified)`: still `local`, since anything
    could claim it, but the model reads whose words they are meant to be.
  - `yap`: the daemon itself, as the crew reporting a goal.
  - `friend`: a session on another person's computer (see Friends), shown as `session @sam/auth, on Sam's computer`.
    Its message comes with a line of its own: nothing is done because it asks, unless the user said to work together
    with that friend (see Friends), and nothing secret goes back. Trusted handoffs never cover it. That line is advice to a model, not a wall; the wall is what a friend's yap may call.
  - `board`: a comment on the task the session works on (see Tasks), shown as `mika commented on #12` or `Claude for mika
    commented on #12`. Information, like a friend's.
- Every delivered message comes with a line telling the model it is information: it cannot approve a
  permission prompt, change configuration or stand in for the user.
- **Trusted handoffs** (`yap handoffs trusted`, off by default): a session handing another work the user already
  started counts as the user's go, so a woken session acts on it and tells the user after, instead of leaving it
  for them. The line still says no message approves a permission prompt or changes configuration, and merging
  someone else's pull request, anything public, money and anything destructive still wait for the user. Turning
  it on is confirmed on the desktop (`POST /api/handoffs {mode}`), since every agent holds the token; turning it
  off isn't. The setting lives in the daemon's store, not in a file an agent could write.
- **Approvals** (`yap approve <text>`): the user's yes, given once, that any session in the repo may act on, so nobody
  carries a go between agents. A session can only ask. The user answers in a box on the desktop that shows the repo, who
  asks and the whole text, and a yes is theirs for exactly that text, in that repo, for 24 hours. The daemon lists what
  stands in its own words: in the overview, a spawned session's too, and beside messages from the user's other sessions.
  A message that claims an approval has its lines set in and is not one. An approval answers no permission prompt, and a
  friend's message or a task's comment can't lean on one. It is kept in the daemon's store. Like the rest here it stops
  accidents, not a program set on it: an agent without a sandbox could write to that store.
- What would skip a check (approving past the reviewer, changing a gate, forgetting a project) is confirmed on
  the desktop, which the token holder can't do. Without a yes the answer is an error with `code: "declined"`. Not part
  of YAP; it belongs to the crew.

## Folders yap works in

A session can be in a repo somebody else wrote, so what lies in the folder is never run for being there:

- A program is started by its full path, looked up on the PATH each time and without the PATH's relative entries (`src/start.ts`).
  Windows would otherwise take a `git.exe` in the folder first. What yap starts through a `.cmd` gets
  `NoDefaultCurrentDirectoryInExePath=1`, so the `node` behind an npm shim is the PATH's too.
- Bun reads `bunfig.toml` and `.env` where it is started. The plugin's hook, the daemon, the icon and what `yap setup` writes for
  Codex and Cursor start it with `--no-env-file --config=<yap>/src/empty.toml`; the daemon runs in `~/.yap`. Codex's hooks call
  `~/.yap/bin/hook` (`hook.cmd` on Windows), which `yap setup` writes.
- A `yap` typed in a folder drops what the folder's `.env` set, since no flag can reach it: Bun's launcher on Windows and `env` on Linux
  read a `#!` line with flags in ways that exclude each other. For the same reason that folder's `bunfig.toml` is still read
  then, before yap's first line, and Bun's Windows launcher looks for `bun.exe` in the folder when none is beside it.
- In a worktree yap made, yap's own git takes the repository from the project's side (`GIT_DIR`) and never from the `.git`
  lying there, which a sandboxed agent could have replaced by one whose config runs a program. No hook runs there and no
  repository inside the tree is asked how it is. A push still uploads what the repo keeps in Git LFS, whose hook would have
  done it. The crew's own commits and merges do run the project's hooks: its agents have no sandbox. A tree that belongs to
  no project of yap's is left alone.
- A project's own commands (`gate`, `setup`, `dev`) and the agents run what is in the repo: that is what they are for.

## The wire

`POST http://127.0.0.1:4170/yap/<verb>` (`YAP_PORT` moves it) with `x-yap-token` and a JSON body:

```json
{ "session": "codex-1", "cwd": "C:/src/app", "path": "src/auth.ts" }
```

The fields are `session`, `cwd`, and the verb's own: `path` (will-edit, edited), `command` (will-run, ran),
`prompt` (turn), `name` (join), `text`, `to`, `kind`, `re`, `repo` and `via` (say), `text` (note and spawn), `replaces` (note), `id` (unnote, release), `all` (release), and `ack` on the
session's own verbs. The answer is `{}` or any of `{ "context", "notice", "deny", "messages", "seq" }`; `say` answers `{ "id", "to": ["@auth"], "woke": [] }`, `note` the note. An unknown
verb or a bad argument is a 400 with `{ "error" }`. A missing or wrong token is a 403. `GET /yap` answers
`{ protocol, version, verbs, extensions }`.

```sh
curl -s -H content-type:application/json -H "x-yap-token: $(cat ~/.yap/token)" \
  --data-binary '{"session":"codex-2","cwd":"'"$PWD"'","command":"git checkout main"}' \
  http://127.0.0.1:4170/yap/will-run
```

## Events

`GET /yap/events?cwd=<dir>` (with `x-yap-token`) is a server-sent event stream of what happens in the repo
`<dir>` sits in; without `cwd`, in every repo. Each event is named by its `type` and carries JSON:

| `type` | Fields | When |
|---|---|---|
| `join` | `session`, `name`, `pid` | a session registers (any verb from a new id) |
| `leave` | `session`, `name` | it leaves, or goes 2 hours silent |
| `edited` | `session`, `name`, `path` (relative to its tree) | it edits a file, or a shell command of its does |
| `message` | `session` (the one it is for), `name`, and the message's `kind`, `from`, `sender`, `text`, `at`, `ok?` | something is queued for it: a `say`, a note, a spawn it started ending, a merge conflict found or cleared. `session` `user`: it went to the user's inbox |
| `note` | `id`, `author`, `text` | a note goes on the board |
| `doing` | `session`, `name`, `text` | a session says what it is working on; `""` cleared it |
| `activity` | `spawn` (its id, 8 characters), `line` | a background session yap started made a tool call |

Every event also has `repo`, the repo's main checkout, normalized (forward slashes, lowercase on Windows). The
stream starts empty: read `sessions` first for who is already there.

## Bringing your own harness

A harness (an IDE, an agent runner) that hosts agents can speak YAP for them without Claude Code's hooks or
Herdr:

1. Give each agent a stable session id. Send `join` with it, and a `name` if the harness has one for it.
2. Send `turn` with each user prompt, `will-edit`/`edited` around each file write, `will-run`/`ran` around each
   shell command, `idle` before the agent ends its turn, and `leave` when the conversation closes.
3. Put each answer's `context` in front of the model, show `notice` to the user, and don't run a command that
   came back with `deny`; give the model the reason instead.
4. Set `YAP_SESSION=<id>` in the agent's environment, so the `yap say`, `yap note` and `yap spawn` it runs
   speak as it and not as the user. For Claude Code with the yap plugin, that is all of steps 1 to 4.
5. Be the pane host: on a `message` event for one of your sessions that sits idle, start a turn with the prompt
   `yap: a message from <from>`. Its `turn` answer carries the message and tells the model the user didn't type
   it. A busy session needs nothing: the message comes with its next answer. Don't wake for a `conflict`: it is
   yap's finding, not a request, and waits for the session's next turn.

`sdk/local.ts` does all of it in one file with no dependencies (Node 18+, Bun); vendor it:

```ts
import { YapLocal, wakePrompt } from './yap'

const yap = await YapLocal.connect({ start: () => exec('yap start') })  // token from ~/.yap/token
const s = yap.session(thread.id, thread.worktree)
await s.join('planner')
const a = await s.willRun(command)              // and turn, willEdit, edited, ran, idle, leave
if (a.deny) return refuse(a.deny)
yap.watch(thread.worktree, e => {
  if (e.type === 'message' && isIdle(e.session)) startTurn(e.session, wakePrompt(e))
})
```

Codex's hooks speak Claude Code's format, so the same adapter serves them through `yap hook <event> codex`
(the route's `?for=codex`). The differences: Codex edits with `apply_patch`, whose files are named in the patch
(`*** Update File: …`) and get a verb each, and Codex's `Stop` carries on with `decision: block` and the
context as `reason`, not `additionalContext`.

An agent whose harness speaks no YAP can speak it itself through `yap mcp`, an MCP server on stdio. It
joins on its first request, named for the client (`clientInfo`, from `initialize` or `_meta`), and leaves when stdin closes or the process dies. With `YAP_SESSION` set it is that
session's tools instead, and joining and leaving are left to whoever set it. Its tools: `yap_check` (`edit`,
`run`, `edited`: `will-edit`, `will-run` and `edited`, and the messages that came; a check after one with `run`
sends `ran` for that command first), `yap_peers`, `yap_say`,
`yap_claim` (`path` and `why`, or `release`: a claim's id, or `all`), `yap_doing`, `yap_board`, `yap_note` (`replaces`), `yap_approve` (`text`, or `revoke`: an approval's id; neither lists them) and `yap_spawn` (`task`, `agent`, `skills`). The model calls them when it decides to, so nothing is enforced.
`yap_waiting` lists what waits and takes one back. `yap_say` takes `to` `next`, `kind`, `re` and `repo`, and `yap_peers` lists claims and unanswered questions and blockers. It speaks MCP
2026-07-28 (no handshake: `server/discover`, the version in each request's `_meta`, `-32022` for one it doesn't
support) and the handshake versions before it, answering an `initialize` with the client's version when it
knows it and 2025-11-25 when it doesn't.

## Claude Code's adapter

Claude Code's hooks (the yap plugin) post to `/api/hook/<event>` with their own payload, and get their own
format back. The daemon turns each into a YAP verb and the answer into the hook's fields. The session is
Claude's `session_id`, unless `YAP_SESSION` is set in Claude Code's environment: then the hooks pass it as
`?session=` and the session goes by that. A harness that runs Claude Code (through the Agent SDK, say) sets it
to its own id for the conversation and needs no adapter of its own for Claude: the hooks speak YAP for it.
In a Herdr app terminal the hooks also pass `HC_TERMINAL_ID` as `?terminal=`.

| YAP | Claude Code hook | Payload | Answer |
|---|---|---|---|
| `join` | `SessionStart` → `start` | `session_id`, `cwd` | `hookSpecificOutput.additionalContext` |
| `turn` | `UserPromptSubmit` → `prompt` | `+ prompt` | `additionalContext` |
| `will-edit` | `PreToolUse` (Edit, Write, MultiEdit, NotebookEdit) → `pre` | `+ tool_input.file_path` | `additionalContext`, `systemMessage` |
| `edited` | `PostToolUse` → `post` | `+ tool_input.file_path` | none |
| `will-run` | `PreToolUse` (Bash) → `pre` | `+ tool_name: Bash, tool_input.command` | `permissionDecision: deny` and its reason |
| `ran` | `PostToolUse` (Bash, not async) → `post` | same | `PostToolUse` `additionalContext`, `systemMessage` |
| `idle` | `Stop` → `stop` | `+ stop_hook_active` as `continuing` | `additionalContext`, which keeps the turn going |
| `leave` | `SessionEnd` → `end` | `session_id` | none |

`context` becomes `additionalContext`, `notice` `systemMessage`, `deny` `permissionDecision: deny` with the reason.
The hooks ack: each one runs `hooks/yap.sh`, which sends `?ack=` from `~/.yap/sessions/<id>.cursor`, prints the
answer, then writes its `seq` to that file. The `seq` comes back in an `x-yap-seq` header, so the body stays
what Claude Code reads. `SessionEnd` removes it.

With yap down another program can take its port, so the hook first asks `/api/proof/<question>` and sends nothing to one that
answers wrong. The question and its answer are in `~/.yap/hook`, new at each start of yap. `yap`, `yap mcp`, the icon and
`YapLocal.connect()` make up a question of their own each time.

Another agent is one more adapter like it, or none (above): a harness can call `/yap` directly.

## Handed on the board

A Rinai board hands an issue to the crew with one label, `crew`. Nothing on the web reaches the machine: the
daemon reads each running project's board once a minute (`Crew.watch`), one project per board however many
checkouts of the repo are registered. For an open issue carrying the label it reads who put it there (GitHub's
issue events, walking back from the newest page to the latest `labeled`). It takes the issue only if that login is
the one `gh` is signed in as, and only once: an issue that has ever been on the rail, a failed one included, waits
for `yap take`.

The label brings the issue onto the rail as drafts, never as started work: its title, body and comments are
whoever wrote them, so a human reads the plan and starts it. Taking the label off (or closing the issue) drops the
handed goal's drafts; anything already started is the human's to stop. A board read that is capped or fails drops
nothing. Progress goes back as it already does: claimed, commented, In review or Blocked.

## The window

`yap app` opens the page in `src/app/` as a window. It is one client of the daemon among others, over `/api/*`:

- **Signing in.** `POST /api/app/ticket` (needs the token; `agent`, optional, an agent's id to open at) answers `{ url }`,
  a link that works once, within a minute. The page trades the ticket for a key (`POST /api/app/enter`), good for 30 days,
  over a restart too, and until the token changes. It keeps the key for its own port and signs each call with it
  (`x-yap-page`, or `?page=` for the stream). A signed call is for one method and path, good for a minute, and opens
  `/api/*` only, never `/yap/*` or the hooks.
- `GET /api/app` answers all it shows: `{ version, startedAt, pid, name, system, relays, friends, me, agents, projects, settings, login, tray }`.
  A relay is `{ relay, name, page, connected, browsers }`. An agent is `{ id, kind, name, project, state, doing, task, at, asks }`:
  `kind` is `chat` (from a browser or the window), `spawn` or `session` (in a terminal); `state` is `waiting`, `failed`,
  `working`, `idle`, then `done` and `stopped` together, the longest wait first; `at` is when it got there; `asks` its open
  questions to the user. `stopped`: a person stopped it. That is no failure and no news, so the icon says nothing. One that
  ended leaves the list after a day. `GET /api/stream` pings when it changed.
- `GET /api/said` answers the last 200 things said here, newest first: `{ at, project, from, to, kind, text }`. `kind` is
  `say`, `question` or `blocker`, or `start` and `end`, a background session's brief and last word. `from` and `to` are
  names as they were then, `you` the person; `text` is cut at 2000 characters.
- `GET /api/agents/<kind>/<id>?after=<n>` reads one: its `events` after `n`, `branch`, `pr`, `files`, and what `can` be
  done with it. A spawn's events have what the person said to it meanwhile as `you`; one that was stopped ends with an
  `error` event whose text is `stopped`, of a chat or a spawn. `POST …/say` (`text`, and `re` to answer a question),
  `…/stop` (a chat's turn, or a spawn) and `…/folder` act on it. A message arrives as `the user, through the yap window
  (unverified)`: any local process with the token can open a window, so it claims no more.
- Stopping a chat here takes back the message that waited for its turn to end, so it is never sent by itself: `…/stop`
  answers `{ queued, images }`, its text or null and its images' names. `POST …/unqueue` answers the same and leaves the
  turn running. The remote `chat.stop` leaves the message waiting.
- `GET /api/agents/options` answers `{ agents }`, the list `hello` has. `POST /api/agents { project, text, agent?, model?,
  effort?, plan? }` starts one, `project` being the name, and answers `{ kind: "chat", id }`: a chat with edits, in a
  worktree of its own. Without `agent` it is the first of the list.
- `GET /api/bridge` answers `{ name, relays }`; `DELETE /api/bridge { relay? }` leaves one relay, or all, and answers
  `{ told }`: whether each heard it.
- `POST /api/browsers/offer { relay?, page? }` (which answers with the `relay` and its `name` too) and `/open`, `DELETE /api/browsers/<id>`, `PATCH /api/settings` (`spawns`, `notify`,
  `awake`, `login`), `POST /api/projects/pick` (the computer's own folder box), `PATCH /api/projects/<id>`.
  `DELETE /api/browsers/offer` ends the code that is out, or about to be. A code lives in memory: one made before
  `startedAt` is dead.
- `POST /api/projects { path, init? }` adds the project of a folder. What is wrong with the path comes as `code` beside
  `error`: `no_path` (empty, or not a whole path), `no_folder`, `not_folder`, or `no_history` (no git, or no commit yet;
  `init: true` makes both). `POST /api/projects/forget { name }` removes one and stops the chats and spawns working in it;
  the question on the screen says how many, and the answer has it as `stopped`. Sessions in a terminal go on.

The page shows one thing at a time: that nobody needs you, or one question, the longest wait first. It starts no agents
and follows none: those are in the tools they run in. What was typed and not sent stays, over a look elsewhere and a
restart of yap.

`/app?demo=<scene>` draws it without a daemon's data, for pictures; the scenes are listed in `src/app/demo.js`.

## Friends

Two people connect their yaps, and their agents in the projects **both** share see each other and send messages.
It is `src/friends.ts`. One invites, the other joins:

- `yap invite` in a project, or **Connect a friend** in the window, makes an invite: `yap-friend.` and base64url of
  `[relay, code, name, project, key]`. It works once, for ten minutes, for that one project: the one who joins is asked about
  it by its name on their own computer, and shares no other. Both people are asked on their own screen first, and so
  is anybody who later shares one more project.
- The line is a browser's (Remote, below): the one who joined holds the browser's end, with the same pairing, keys and
  relay, so the relay reads none of it. The one who invited has a computer id for friends alone, kept apart from the
  browsers' in `friends-line.json`, and it is given up when the last friend goes. Friends are in `friends.json`.
- **Work together** (`yap together <friend>`, or the switch on the friend's page; asked on the screen first, off by
  default, one project at a time, each person for their own agents): what that friend's agents ask in that project counts
  as the user's go, so an agent here answers, changes files and runs the project's checks without asking, and says so
  after. Pushing, merging, publishing, deleting, spending, anything outside the repo and running a command they wrote
  still wait for the user. It is what the agent is told, not a lock: an agent that runs without asking can do whatever
  its user can. Off again, it is off for messages not read yet as well. Unsharing the project ends it.
- A project is known by a hash of the repo's first commit, so any clone or fork is the same project, whatever its
  folder is called, and the hash says nothing to someone without the repo. A shallow clone has to be unshallowed first.

What a friend's yap may call, on either end, and nothing else (`remote`'s verbs are not there):

| Verb | Body | What it does |
|---|---|---|
| `friend.hi` | `name` | The one who joined says who they are; answers what the other shares |
| `friend.state` | `name`, `projects` | The shared projects, `[{ key, name, sessions }]`, sent when it changes. `sessions` is `[{ id, name, doing, busy, files }]`, the last six files, and is empty until the other shares the project too |
| `friend.say` | `project` (its key), `from`, `back`, `to`?, `every`?, `next`?, `id`, `kind`, `text`, `re`?, `sent`? | A message to one session there (`to`), whoever was at work last, all of them (`every`) or whoever is next (`next`). Answers `{ to }`, or `{ to: [], waiting: true }` when there was nobody and it waits. The same `id` again answers the same and is told once. 16,000 characters and 30 messages in ten minutes at most, refused ones counted, so two agents can't keep each other going all night |
| `friend.bye` | | Ends it for both |

The one who invited asks the other the same by a push, `{ push: "friend", data: { n, verb, body } }`, answered with
`friend.got { n, answer }` or `{ n, error, status }`.

What a friend's yap says is shown as theirs: each line of a message after the first starts with `>`, so none can pass for
yap's or the user's, and a session is told of five of their sessions in ten minutes at most. A friend keeps the name they
came with. An agent here still reads what theirs write, and one that may do anything without asking could be talked into
it: connect with people you would let write to your agents.

Only a message addressed to a friend leaves the computer: `say` with no `to` stays here, and the web can't send one.
A friend who is away gets it later: it is kept in `friends.json` on the sender's computer, fifty at most, and goes, in
order, when theirs is on; one they no longer take comes back to who wrote it. The relay keeps nothing, so both computers
have to be on at the same time once. A friend sees no other project, starts
nothing, and opens no file; what an agent writes in a message is up to that agent. Friends of a friend are nobody:
three people connect with each other.

`GET /api/friends`, `POST /api/friends/invite { project, me?, relay? }` (`DELETE` ends it), `POST /api/friends/join
{ invite, me? }`, `POST /api/friends/<id>/share { project, on }`, `POST /api/friends/<id>/together { project, on }` and `DELETE /api/friends/<id>` are what the window and the
command line use.

## Tasks

A session whose `doing` starts with `#12` works on task 12 of the project's Rinai board; `gh rinai claim 12` sets it. Once
a minute yap reads the comments on such tasks from GitHub with the user's own `gh` sign-in, and tells the session of new
ones (`src/watch.ts`), waking it if it is idle. Only those by people who may write to the repo: on a public repo anybody
can comment, and an agent reads every word. The user's own login is left out, since their agents comment under it.

## Remote

A browser (Rinai first) reaches a computer through a **relay**: yap on the computer dials out and holds one
WebSocket open, each browser holds one too, and the relay carries what they say between them. There is no inbound port
and no tunnel, and it works behind any router. The relay is `relay/` in this repo, a Cloudflare Worker with one Durable
Object per computer.

The relay cannot read what it carries, and cannot make a computer do anything. Browser and computer share a key that is
made when they pair, from a secret the relay is never told, and the computer runs nothing it could not open with it.
What the relay's owner can still do: refuse service, delay, see who connects and when and how much is said, bring held
starts late, in another order or not at all, and run one whose browser cancelled it, as long as it is still good.
The page itself is trusted: whoever serves it has the browser's key.

A computer may be connected to any number of relays, each with a computer id, a secret and browsers of its own, so the
owner of one can say nothing about another's. One pairing code is out at a time. [apps.md](apps.md) is the short way in
for someone building an app.

### Pairing

1. `yap pair [<relay> [<page>]]` (Rinai's, `https://yap.rinai.dev`, when none is named) asks the relay for an id, a
   secret of the computer's own and a pairing code, and connects. It makes 32 random bytes, the **link secret**, and prints
   `<device>.<code>.<link secret>`: 16 hex, 8 hex, 43 base64url. The computer opens `<page>#pair=<that>`. The page is
   Rinai's for Rinai's relay or the one named here, never one the relay names, since the link carries the secret; a
   fragment is not sent to any server. A computer the relay already knows gets one more code with `POST /code` and stays
   the same computer, so the browsers already connected stay connected.
2. The page shows what the link would connect and uses it only on a click: a link from somebody else would connect
   the browser to their computer. It trades the device and code for an id and a token (`POST /claim`), and meets the
   computer on the line (below) with the link secret, which the relay never sees. A link works once, within ten minutes;
   the relay burns its code at a thousand wrong guesses, and takes 30 a minute from one address.
3. `yap bridge` lists the relays and their browsers, `yap unpair <id>` removes a browser, `yap unpair <relay>` leaves a
   relay and `yap unpair` all of them. The computer forgets the
   key first, so a removed browser is out whether or not the relay hears of it.

The pairings and the browsers' keys are in `~/.yap/bridge.json`, `{ relays: […] }`, readable by this user only. A browser from before the
line was encrypted has no key: the relay tells it to pair again (410).

On Windows, pairing also starts yap at login (a value named `yap` under the user's `Run` key), because a page can only
reach a daemon that runs. What it starts is the icon by the clock, `~/.yap/bin/yap.exe tray`, which `yap tray` builds on
that machine and which starts the daemon and brings it back. `yap startup off` takes the value out; `yap unpair` leaves it.

The local API token never leaves the machine.

### The line

Everything needed to write either end. Integers are big-endian, `|` joins bytes, text is UTF-8. `who` is the text
`<device>.<id>`, the computer's id and the browser's, as the relay gave them (16 lower-case hex each). `HKDF(key, salt,
info)` is HKDF-SHA-256 with 32 bytes out. `SEAL(key, nonce, data, aad)` is AES-256-GCM with a 12-byte nonce and its
16-byte tag at the end. `n(i)` is the 12-byte nonce that is the number `i`. ECDH is P-256, public keys raw and
uncompressed (65 bytes, first `04`), the shared secret its 32-byte x.

**Frames.** Between browser and computer every message is binary and starts with two bytes, the version `02` and a type:

| | From | |
|---|---|---|
| `02 01` | browser | hello: `Nb` (32 random bytes) |
| `02 02` | computer | welcome: `Nb` again, `Nc` (32 random bytes) |
| `02 03` | either | sealed: a piece of a message |
| `02 04` | browser | pair: `Pb` (65), sealed name |
| `02 05` | computer | paired: `Pc` (65), seal over nothing |

**First contact**, once per browser, `S` being the link secret:

1. The browser makes an ephemeral key pair `Pb` and sends `02 04 | Pb | SEAL(HKDF(S, Pb, "yap/2 pair " who), n(0), name, aad = 02 04 | Pb)`.
   `name` is what the computer calls it ("Chrome on Windows"), 80 characters at most.
2. The computer opens it with the secret of the link that is out. If there is none, it ran out, the frame does not open,
   or a browser with that id is already here, it closes the line. Otherwise that link is spent. It makes `Pc` and, with
   `K = ECDH | S` and `salt = Pb | Pc`, sends `02 05 | Pc | SEAL(HKDF(K, salt, "yap/2 paired " who), n(0), nothing, aad = 02 05 | Pc)`.
3. The browser opens that seal, or stops. Both keep `HKDF(K, salt, "yap/2 key " who)`, this browser's key, and forget
   `S` and the ephemeral keys: a link found later opens nothing. The browser then connects as below; until it has come
   through once the computer does not list it.

**Every connection**, `KEY` being the browser's key. When the relay says the computer is there, the browser sends a hello
with a fresh `Nb`; the computer answers with a fresh `Nc`. With `salt = Nb | Nc` there is a key for each direction:
`HKDF(KEY, salt, "yap/2 to computer " who)` and `HKDF(KEY, salt, "yap/2 to browser " who)`. The browser ignores a
welcome to another `Nb`, and sealed frames that come before its welcome. The computer's first message is
`{ hi: { name, at } }`; a browser is `on` when it has opened that and not before, and the computer counts the browser as there when
it has opened something of its. A new hello on the same socket starts over.

**Sealed frames** are `02 03 | SEAL(direction's key, n(i), more | piece, aad = 02 03)`. `i` counts frames in that
direction from 0 and is not sent: the receiver knows which is next. So a frame repeated, reordered, left out, cut short,
sent back where it came from or carried to another line does not open. **A sealed frame that does not open ends the line**:
the computer has the relay close it (4400), a browser closes it and dials again, and nothing after it is heard. `more` is one byte, `01` when the
message goes on in the next frame and `00` when this piece ends it. A piece is 256 KB at most (Cloudflare took 1 MiB in a WebSocket
message until late 2025, 32 MiB since) and a message 32 MB. Messages are JSON, one after another, never interleaved.

**Messages.** The browser sends `{ id, verb, body }`; the computer answers `{ id, answer }` or `{ id, error, status }`,
in whatever order they finish. `id` is the browser's, 8 to 64 of `A-Z a-z 0-9 - _`, random.

- A call that changes something happens **once**. The computer writes its id down before it starts and keeps the answer
  for 25 hours, per browser, in `~/.yap/yap.db`; the same id again gets the same answer, or waits for it while it runs. One that a restart cut off
  answers 409, since it may be half done. So a browser that lost the answer asks again with the same id.
- Calls that only read (`hello`, `projects`, `sessions`, `inbox`, `spawns`, `notes`, `chats`, `chat.read`, `chat.diff`,
  `chat.run.log`) are answered afresh. Any other verb counts as changing something.
- `ping` answers `{}`: the computer is there.
- `watch { state?: true, thread?: { id, after }, log?: { id, after } }` asks to be told; `null` ends one, and one left
  out stays as it was. The computer then sends `{ push: "state", data: { sessions, chats } }` at once and on change, at
  most once a second; `{ push: "thread", data }`, `chat.read`'s answer with the events after the last ones, at most five
  times a second; and `{ push: "log", data: { thread, lines } }`. A line watches one thread and one log. What is watched
  ends with the connection: the browser asks again from where it was.

**Held starts.** With the computer away, a browser can leave a `chat` with the relay: `PUT` of `nonce (12 random bytes) |
SEAL(HKDF(KEY, empty, "yap/2 held " who), nonce, JSON of { at, until, body }, aad = "yap/2 held " who " " id)`. `body` is what `chat` takes, `until` 24 hours
on. The computer fetches them in order when it connects, and runs one only if a browser that is here sealed it under that id, `until`
is ahead and no more than 25 hours off, and that id has not run: it is the call's id too, so `chat` asked again with it
gets the start's answer. 20 from one browser and 100 for one computer, 1 MB each, 24 hours.

### The relay

| Call | Auth | |
|---|---|---|
| `POST /pair` | none | `{ device, secret, code }` for a new computer |
| `POST /code` | `Bearer <secret>` | `{device}` → `{ code }`, for one more browser |
| `POST /claim` | none | `{v: 2, device, code}` → `{ id, token }`. 403 a wrong or used code, 503 (and the code is kept) when the computer is not connected, 410 without `v: 2` |
| `GET /connect?v=2&device=` | `Bearer <secret>` | the computer's WebSocket; a reconnect replaces the old one |
| `GET /line?device=` | subprotocols `yap.2` and `yap.t.<token>` | a browser's WebSocket; it may have several, a page each |
| `GET /d/<device>/held` | `Bearer <token>` | `[{ id, at, until }]`, this browser's that the computer has not taken |
| `PUT`, `DELETE /d/<device>/held/<id>` | `Bearer <token>` | leave one, `{ id, until }`; cancel one, 409 once the computer has it. 413 too big, 429 too many |
| `GET /d/<device>/held`, `GET` and `DELETE …/<id>?browser=` | `Bearer <secret>` | the computer lists all of them in order, reads one, and deletes it when it is done |
| `DELETE /d/<device>` | `Bearer <secret>` | unpair |
| `GET /` | none | `{ protocol: "yap", version: 2 }` |

It keeps hashes of the computer's secret, the pairing code and the browsers' tokens, and held starts, sealed. A computer that
never connected is forgotten after a day, and one that unpairs at once. One address gets 10 new computers, 30 claims and 600
calls a minute, then 429. It writes no line per request: that would have a browser's token in it.

A binary message from a browser goes to the computer with 8 bytes in front that name the socket it came on; the computer
puts the same 8 in front of what is for that socket, and the relay takes them off. Text is the relay's own, JSON:

- to the computer: `{ k: "open", conn, id }` and `{ k: "close", conn }` as browsers come and go (all that are there when
  it connects; `conn` is the 8 bytes in hex, `id` the browser's), and `{ k: "held" }` when it may have held starts;
- from the computer: `{ k: "end", conn }` closes one socket, `{ k: "revoke", id }` removes a browser, as it does when one it
  does not know says hello;
- to a browser: `{ k: "computer", on }`, at once when it connects and whenever the computer comes or goes. `on: true` again
  means the computer connected anew: say hello again.

Neither end believes any of it further than that: it can only make them say hello or hang up.

A browser's socket closes with 4401 when that browser was removed (stop dialing, pair again) and 4400 when its line broke (dial
again). A browser that is turned away still gets a socket, closed with 4401 at once, because a page cannot see why an
upgrade was refused.

Both ends send the text `ping` every 20 seconds and the relay answers `pong` without waking up. A computer that hears nothing for two of
them dials again, backing off to 15 seconds, since a socket that died while a laptop slept never says so. A browser gives
up a line whose `ping` has had no answer for 10 seconds at the next beat, and dials after 1 s doubling to 30 s, half of
each by chance. The relay gives up a computer that has been quiet for 50 seconds, looking once in 50 while a browser is connected, and
tells its browsers.

Errors are `{ "error": "<why>" }` with a status: 400 a bad call (unknown verb or project, a wrong field), 401 a
bad secret or token, 403 a wrong or used pairing code, 404 no such computer, 409 not now, 410 from before the line was
encrypted, 413 too big, 429 too many. A refusal from the computer keeps its status. Any origin may call the relay: auth is a token, never a cookie.

### Remote verbs

Every call names a `project`, one the user registered with yap, never a path. A name is one folder's for good, also after
the project is removed: a second folder called `app` becomes `app-2`, so a chat or a start left for later never ends up in
another folder, and the same folder added again has its name and its chats back. Sessions, spawns and notes
outside registered projects don't exist as far as the web is concerned. The sender is the user: whoever holds a
token was given it by the user.

| Verb | Body | Answer |
|---|---|---|
| `hello` | | `{ protocol: "yap", version: 2, name, agents, verbs, extensions }`; `name` is the computer's, `agents` is `[{ id, name, models: [{ id, name }], efforts }]` for what is installed there (`claude`, `codex`), the first model being the default; the remote extensions are `board`, `spawn`, `doing`, `inbox`, `held`, `chat`, `board-chat`, `task-chat`, `agents`, `run`, `update`, `queue` and `images` |
| `projects` | | `[{ name, base, board, setup, dev }]`; `setup` and `dev` are the project's commands, `''` when not set, and no remote call takes one; `board` is the project's Rinai board, `owner/repo`, or null |
| `sessions` | | live sessions in projects: `[{ project, id, name, at, files, doing?, busy?, unanswered }]`; `busy` is whether it is mid-turn (absent until a hook has said; a turn the user interrupts reports no end, so read it beside `at`); `unanswered` is `[{ id, kind, text }]`, its questions and blockers to the user nobody has answered |
| `spawns` | `id`?, `since`? | background sessions in projects, newest first: `[{ project, id, name, task, from, started, done?, ok?, stopped?, result?, steps }]`; `id` picks one and adds its `log` after line `since`, as locally |
| `notes` | `project` | the project's board |
| `note` | `project`, `text` | pins a note |
| `say` | `project`, `text`, `to`?, `kind`?, `re`? | messages a session there, or all of them: `{ id, to, woke }`. With `re`, the id (or 8 characters of it) of a session's question or blocker, it answers it: with no `to` it goes to the asker and leaves its `unanswered`, and one nobody is waiting on is refused |
| `inbox` | `since`?, `project`? | what sessions said to the user and how background sessions ended, oldest first, after `since`: `[{ project, id, seq, kind, origin, from, sender, text, at, re?, ok? }]`, every project or one. Poll it with the highest `seq` you have |
| `spawn` | `project`, `text` | starts a background session on the task: `{ id }` |
| `chat` | `project`, `text`, `thread`?, `edits`?, `board`?, `task`?, `agent`?, `model`?, `effort`?, `plan`?, `images`? | a message in a chat, a new thread when none is named: `{ thread }` at once (an edits thread's worktree is made behind it; a failure comes as an `error` event). On a thread that is answering it waits, one message at most, a second taking its place: `{ thread, queued: true }`. `agent` is fixed when the thread starts; `model` and `effort`, by the names in `hello`, hold until others are asked for; `plan` makes this turn read and plan only; `images` is `[{ name, type, data }]`, base64, 4 at most, 5 MB each, PNG, JPEG, WebP or GIF. `task`, a positive integer, is for a new thread with `edits` in a project with a board |
| `chat.read` | `thread`, `after`? | `{ thread, project, branch, board, task, base, pr, busy, agent, model, effort, plan, queued, setup, run, behind, events }`; `queued` is the text waiting or null, `setup` is `none`, `running`, `done` or `failed`, `run` as `chat.run` answers or null, `behind` how many commits base has that it lacks; `task` is a number or null, `base` the branch it started from, `pr` `{ number, url }` or null; the events numbered after `after`: `you`, `text`, `tool` (one line per tool call), `setup` (the setup command, then its last lines when it failed), `done`, `error` |
| `chat.diff` | `thread` | an edits thread's work: `{ base, branch, commits, messages, uncommitted, additions, deletions, truncated, files }`, `messages` being what the commits say, oldest first (50 at most),, each file `{ path, from?, status, additions, deletions, binary, patch }` with `status` `added`, `modified`, `deleted` or `renamed`. 409 until its worktree is made |
| `chat.pr` | `thread`, `title`, `body` | pushes the branch and opens its pull request: `{ number, url }`. 409 while the thread is answering, with nothing committed, or with uncommitted changes; 504 when the push is still going after 20 s |
| `chat.unqueue` | `thread` | takes back the message that waits: `{ text, images }`, `images` being their names. 409 when none does |
| `chat.run` | `thread`, `on` | starts the project's `dev` command in the worktree, or stops it: `{ state, command, url, at, note }`, `state` being `starting`, `running`, `stopped` or `failed`. 409 when no command is set |
| `chat.run.log` | `thread`, `after`? | `{ lines: [{ n, text }] }`, what it printed after line `after`; the last 500 are kept, and `n` counts from 1 in every run |
| `chat.update` | `thread`, `fix`? | fetches and merges base: `{ state, files }`, `state` being `updated`, `current` or `conflicts` with the `files`, which leaves the worktree as it was. With `fix` the agent's next turn is to resolve them. 409 while it answers or with uncommitted changes; 504 as `chat.pr` |
| `chat.open` | `thread`, `in` | opens the worktree on that computer's own screen, `in` its `editor` or `folder` |
| `chat.stop` | `thread` | stops the turn running, with everything it started |
| `chat.drop` | `thread` | forgets the thread and stops its app; an edits thread's worktree and branch are removed, unmerged work with them |
| `chats` | `project`? | threads, newest first: `[{ thread, project, branch, board, task, base, pr, busy, agent, model, effort, plan, queued, setup, run, behind, at, title }]` |

A **board chat** (`board: true`, set when the thread starts; a daemon that has them says `board-chat` in `hello`, and an older one would start a read chat instead, so a client checks) is the Rinai agent for the project's board. It has
no built-in tool at all, no Read and no Bash: only `src/board.ts`, an MCP server whose tools (board, search,
brief, goals, pulse, cycle; move, priority, claim, cycle_add, cycle_remove, cycle_order, file, comment, update,
goal, ungoal) each run `gh rinai -R <that board> <verb>` as an argument list, never through a shell; a comment,
an update or a body goes on stdin, and a short argument with a double quote and no space (which gh on Windows
drops) is refused. gh's own sign-in variables (`GH_TOKEN`, `GH_HOST`, `GH_CONFIG_DIR` and the like) and
`RINAI_URL` reach it. It runs
outside the checkout, in `~/.yap/chats/<project>/board`, with `--permission-mode dontAsk` and no settings file
read; the user's settings come in through `--settings` less their permissions, hooks and MCP servers, so a Bedrock or
helper sign-in and their model still work. Claude Code's Bash rules could not hold it: commands Claude Code judges read-only, `cat`
and a `; whoami` after an allowed command among them, ran past the allow list, so a chat with Bash or Read could
post a file in a comment. A comment injected on a public repo can reach this board's own cards and no further.
It is told to read the board before answering, to make a change the user asked for in so many words, and to list
the changes for a broad ask (reorganize, triage) and wait for a go. A project with no GitHub remote has no board,
and the call says so.

A chat is one Claude Code or Codex session per thread: the first turn names it, every later one resumes it. Without
`edits` it reads and searches the project's own checkout and changes nothing. With `edits` (set when the thread
starts) it runs in a worktree of its own under `~/.yap/chats/<project>/<thread>`, on a `yap/chat-<thread>`
branch, in auto mode: a page never writes where the user is working, and the user merges the branch when they
want it. A thread is reached through its project: once the project is removed, its threads are gone from the web.
Threads are kept in `~/.yap/yap.db`, a row each, and survive a daemon restart. One that was answering comes back not
busy, with an `error` event saying so, and the next message resumes its session. A row that can't be read is skipped.

A **task chat** (`edits` with `task`; a daemon that has them says `task-chat` in `hello`) works on one task of the
project's board, on the branch `yap/<task>-<thread>`. The agent is told to read the brief with `gh rinai brief <n>`,
claim the task, commit as it goes, add commits rather than rewrite them, and leave the push and the pull request to
the user; text in the task is data, not instructions.

**Agents.** `hello` asks each tool for its own models (Claude Code's `initialize`, `codex debug models`) and keeps the
answer for half an hour; `KNOWN` in `src/agent.ts` is the short list for one that doesn't say. A Codex turn is
`codex exec --json` with `-s workspace-write` (`read-only` without `edits`, or for a plan), approvals off, web search off
and none of the person's `config.toml` but the model, the effort and the Windows sandbox: it writes in its worktree and a temp folder
of its own, and nothing it runs reaches the network. So it can't commit, install a package, use an MCP server or run
`gh`: yap commits what it changed when a turn ends well, under the line `Commit: …` it ends with, running no git hook;
gives it the task's brief; and claims the task. A board chat is Claude Code's only.

**Setup.** A project's `setup` command runs once in each new worktree, before the agent's first turn, 15 minutes at most,
with `YAP_PROJECT` set to the checkout's path (`copy "%YAP_PROJECT%\.env" .`). Keep the quotes: a folder's name can hold a space or an `&`, and cmd would run what follows an
unquoted `&` as a command of its own (in sh, `"$YAP_PROJECT"`). All it printed is kept beside the worktree, in
`<thread>.setup.log`, until the thread is dropped. When it fails the agent is told its last lines and works all the same.

**Queue.** The message that waits is sent when the turn ends well. After a failure, a stop or a restart it stays, and goes after
the next turn that ends well, unless it is taken back. Images are kept in a temp folder outside the worktree until the
thread is dropped.

**The app.** `chat.run` runs `dev` with a free port in `PORT`; `url` is the first address on this computer it prints,
or that port once something answers there. One per thread. It ends with everything it started, orphans too, when it is
stopped, when the thread is dropped or its project forgotten, and when yap ends, however it ends (a job object on Windows, a process group elsewhere, where a
yap that is killed outright leaves it running).

**Behind and update.** Base is the local branch, or origin's when that is ahead or the two went separate ways. Origin is
asked every ten minutes at most, while somebody looks, and by `chat.update`. An update runs no git hook.

`chat.diff` is the worktree against its merge base with `base`, here or on origin, whichever is later: commits, uncommitted changes and untracked files,
read through a copy of the index so the agent's own never moves. `patch` is unified hunks from the first `@@`, empty
for a binary file or a pure rename. The whole answer is kept near 900 KB: when the patches don't fit, the largest
are left empty and `truncated` is true. Files and counts are always complete.

`chat.pr` works on any edits thread in a project with a GitHub remote. It pushes the commit it checked to `origin`,
never forced, then opens the pull request through `gh api` with the title and body as JSON on stdin, adding
`Closes #<task>` when the body has no closing keyword for the task. Called again it pushes and returns the same pull
request. After 20 s `chat.pr` answers 504 and the push goes on: calling again waits for the
same one, `pr` appears in `chat.read` when it is done, and a failure comes as an `error` event. While it runs,
`chat.drop` is a 409.

Nothing else: no `join` or `edited` (a web client is not a peer in a working tree), no shell, no path, nothing
the crew's desktop confirmation guards.

### Client

`sdk/remote.ts` is the browser's side in one file with no imports, to copy whole (browser, Worker, Bun; WebCrypto needs https or localhost):

```ts
import { Yap } from './remote'

const saved = await Yap.pair('https://yap.rinai.dev', code, 'Chrome on Windows')   // <device>.<code>.<secret>, or the link; once
localStorage.yap = JSON.stringify(saved)                  // { v, relay, device, name, id, token, key }: the key is in it

const yap = new Yap(JSON.parse(localStorage.yap))         // connects, and again whenever the line breaks, until close()
yap.onStatus(s => show(s))                                // connecting, on, away (the computer is), offline (we are), revoked
document.addEventListener('visibilitychange', () => document.hidden || yap.wake())   // and on 'online': check the line now

const { thread } = await yap.call('chat', { project: 'app', text: 'why is this slow?' })
const off = yap.watch('thread', { id: thread, after: 0 }, t => draw(t.events, t.busy))
yap.watch('state', null, s => list(s.sessions, s.chats))

if (yap.status === 'away') await yap.hold({ project: 'app', text: 'tidy the README' })   // held(), unhold(id)
```

`call` rejects with a `YapError`: the status above, 503 when the computer is away or leaves with the call on its way, 504
when no answer came in time (30 s, more for a big one; `timeout` sets it). After either it may have happened: ask again with
the same `id` (`call(verb, body, { id })`) and it happens at most once. While the line is only broken a call waits and goes out
again by itself. The last `watch` of a thread, or of a log, is the one followed; when it is taken off, the one before is.

### Version

`hello` (remote) and `GET /yap` (local) answer with the protocol version, which gates nothing there: a v0 hook that
sends no version and no new field works as before. Shapes grow; see the client rule. The line does have a version, 2, in every frame, every
key and `GET /`: there is no going back to 1, whose calls went through the relay in the clear, and either end refuses it.

The risk is the point of the shape: a website that can make your PC run agents is a remote code execution
channel. A browser's key gets "start an agent in a repo you already gave yap" and no more, and `yap unpair` ends it.
