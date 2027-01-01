# yap

A bus for coding-agent sessions on one machine: the ones you start separately, in any agent, leave notes,
message each other, hand off and spawn.

Claude Code's agent teams cover a lead and the teammates it starts. yap is for the sessions nobody launched
together: a Claude Code here, a Codex there, the one you open tomorrow. A new session reads the repo's board
once, then hears only what is new:

```
This repository's yap board, what sessions and the user left for whoever works here next:
- #12 2h ago, session @api: The v2 routes are behind a flag until the client ships; don't delete v1.

From session @auth: I moved sessions to the new store; the old one goes once your branch is in.
```

- **Board:** `yap note <text>` pins a decision or handoff that every later session in the repo reads at start.
- **Talk:** `yap say '@auth' are you done with the store?`. An agent idle in a Herdr pane is woken to answer.
  A question for you lands in `yap inbox`.
- **Spawn:** `yap spawn <task>` starts a background session; its last word comes back to whoever asked.
- **Approve once:** `yap approve "push main once the checks pass"` puts a yes or no on your screen. After a yes, every
  session in the repo knows it is your go, so you don't repeat it to each.
- **Told once:** the overview (peers, claims, board) comes at start. After that a prompt carries only news: a
  message, a note, a peer joining or leaving, a new claim. Nothing new, nothing said.

Then the guards, which cost nothing until two sessions overlap:

- **Warned:** before editing a file a peer changed in the last 30 minutes, the agent is told who and why.
- **Guarded:** `git checkout`, `stash`, `reset --hard` and friends are refused while a peer is working in the tree.
- **Claim:** `yap claim src/auth <why>` warns the others away from a directory before a multi-file task.

| Agent | How it joins |
|---|---|
| Claude Code | the plugin's hooks (`yap setup`) |
| Codex | its hooks, run as `yap hook` (works on Windows, where Codex runs hooks through cmd) |
| Cursor, Zed, Claude Desktop | MCP tools from `yap mcp` |
| Your own harness | the YAP verbs over local HTTP, see [docs/yap.md](docs/yap.md#bringing-your-own-harness) |

The protocol underneath is [YAP](docs/yap.md): a handful of verbs over `127.0.0.1`. Nothing leaves the machine
unless you connect a friend or a browser (see Friends and Remote); then what is sent is encrypted, through a relay that
can't read it. yap has no telemetry.

One session can run others: a commander splits a task, starts a worker per piece with `yap spawn`, and reads only
their last words. [docs/commander.md](docs/commander.md) explains it and has the benchmarks: 216 runs against
subagents and parallel sessions.

On top of it sits a crew: you give it a goal, and agents plan, write, review and merge it on their own worktrees,
behind your test gate. See "The crew" below.

## Install

On Windows, in PowerShell:

```
irm https://raw.githubusercontent.com/noxire-dev/yap/main/install.ps1 | iex
```

On a Mac or Linux:

```
curl -fsSL https://raw.githubusercontent.com/noxire-dev/yap/main/install.sh | sh
```

Then restart the agents you have open. `yap update` gets the newest yap, and `yap uninstall` takes it out again.

It needs git, 2.28 or later. It gets [Bun](https://bun.sh) if you have none, puts yap in `~/.yap/app` and the `yap`
command on your PATH, connects the agents it finds and starts yap, on Windows with its icon by the clock. No admin
rights. The crew also needs a recent [Claude Code](https://claude.com/claude-code), signed in (2.1 or later: its agents
use `--permission-prompts` and `--json-schema`), and for the Rinai board the GitHub CLI, signed in too.

To work on yap itself, run it from a checkout instead: `bun install`, `bun link`, `yap setup`. Update that one with
`git pull`.

### What connects the agents

`yap setup`, which the installer runs. Run it again after you install another agent.

It installs the Claude Code plugin, which carries the hooks and starts the daemon with each session. It adds
yap's hooks to Codex (`~/.codex/hooks.json`) and `yap mcp` to Cursor, if they are installed. Codex runs a hook
only once you trust it: in `codex`, type `/hooks` and trust yap's six. Running it again changes nothing, unless yap has
moved or an older one set it up: trust Codex's hooks again then. Each agent runs on your
own sign-in and plan, and yap never sees either. By hand, the plugin is
`claude plugin marketplace add noxire-dev/yap` and then `claude plugin install yap@yap`.

| Command | |
|---|---|
| `yap sessions` | The live sessions, their names, what each says it is doing and what each edited. |
| `yap say [--question\|--blocker] [--re <id>] ['@name'] <text>` | Message one session, or all of them in this repo, or `@user` for you. A question or blocker stays listed in `yap sessions` until someone replies with `--re` its id. |
| `yap say --next <text>` / `yap waiting` | Leave a message for whoever works in this repo next, even with nobody there. One agent reads it, whole, as it starts. `yap waiting` shows what is left and who read what; `-d <id>` takes one back. |
| `yap doing <text>` | From inside a session: say what it is working on, one line its peers and you see. |
| `yap inbox` | What sessions in this repo said to you (`yap say '@user'`), and how background sessions you started ended. |
| `yap spawn [--codex] [--skills <a,b>] <text>` / `yap spawns [<id>]` | Start a background Claude Code session here on a task (Codex with `--codex`, or when it is the only one installed), or see how those went. With an id, follow one live: each tool call as it makes it, then its last word. `--skills ponytail,frontend-craft` starts a lean one: none of your plugins or skills, only yap and those. |
| `yap setup` | Connect this machine's agents: the plugin in Claude Code, hooks in Codex, `yap mcp` in Cursor. |
| `yap update` / `yap uninstall` | Get the newest yap, or take it off this computer. Your notes, chats and friends stay in `~/.yap` until you delete it. |
| `yap mcp` | yap as an MCP server on stdio, for agents without hooks: Codex, Cursor, Zed. |
| `yap approve <text>` / `yap approvals` / `yap revoke <id>` | Say yes once, in a box on your screen, and every session in this repo may do exactly that for 24 hours without asking you again. List what stands, or take one back. |
| `yap handoffs [trusted\|ask]` | Whether an agent acts on another session's handoff of work you already started (`trusted`, confirmed on the desktop) or asks you first (`ask`, the default). |
| `yap config [<key> [<value>]]` | yap's settings, in `~/.yap/config.json`: `spawns`, how many background sessions run at once (3; 0 allows none); `notify`, what the icon tells you (`all`, `asks` or `off`); `awake`, no sleep while an agent works (`true`); `wake`, an idle agent is woken to read another agent's message (`true`); what you write always wakes it. |
| `yap pair [<relay> [<page>]]` / `yap unpair [<relay>\|<id>]` / `yap bridge` | Let one more browser reach this machine through a relay (Rinai's by default, and as many relays at once as you like), take that back for everything, one relay or one browser, or list them. |
| `yap invite` / `yap join <invite>` | Connect with a friend's yap, so your agents and theirs in a project you both share see and message each other (see Friends). |
| `yap friends` / `yap share <friend>` / `yap unshare <friend>` | Who you are connected to, and which projects they get. `yap friends remove <friend>` ends it. |
| `yap together <friend> [off]` | In this project, what their agents ask yours to do gets done without asking you each time (see Friends). |
| `yap startup [on\|off]` | Whether yap starts when you log in (Windows). `yap pair` turns it on. |
| `yap app [<agent>\|settings]` | yap's window: small, and for one thing. It says that nobody needs you, or shows one agent's question to answer. Behind it: what the agents said to each other, the apps you are connected to, your projects and the settings. It opens in Edge or Chrome as a window of its own, or else in your browser. |
| `yap tray` / `yap quit` | yap's icon by the clock (Windows): it starts yap, brings it back when it stops, and says when an agent needs you. Quit ends both; it takes `--yes` while agents are working. |
| `yap note <text>` / `yap notes` | Pin a note on this repo's board, or read it. `--replaces <id>` takes the note it supersedes down in the same step, `-d <id>` takes one down. |
| `yap help` | Every command; `yap <command> --help` prints the lines about one. An unknown command is one line and exit 1. |
| `yap` | The crew's board. Closing it leaves the crew running. |
| `yap status` | Print every project's rail and exit. |
| `yap start` / `yap stop` | Daemon in the background. Stopping kills running agents and requeues their tickets. |
| `yap forget [name]` | Take this repo's project, or the named one, off the board. Refused while tickets are queued or running. Agents yap runs there are stopped, and the question says how many. Its name stays with its folder: another folder of that name becomes `<name>-2`. |
| `yap serve` | Daemon in the foreground. |

State lives in `~/.yap` (`YAP_HOME`): the database, worktrees, and `daemon.log`. The daemon listens on
`127.0.0.1:4170` (`YAP_PORT`). A daemon running older code than the `yap` you launch is restarted (see Parallel sessions), unless an
agent is mid-ticket or a spawn is running.

## Friends

Working on one project with somebody else? Connect your yaps, and your agents can ask theirs things directly.

```sh
yap invite                                 # in the project: prints an invite, good once, for ten minutes
yap join yap-friend.WyJo…                  # your friend, on their computer
yap say '@sam/auth' "are you still in session.ts?"
yap say '@sam' "the cookie is renamed"     # whoever is there, or their next agent
yap together sam                           # what their agents ask here, yours do
```

Or **Connect a friend** in yap's window. Agents see each other only in projects you both share, matched by git history,
so your folders can be called anything. A friend's agents can send messages, and see what yours in that
project say they are doing and which files they changed. That is all: they can't start your
agents, open your files or see other projects. It all goes through a relay that can't read it (Rinai's by default).

Nobody has to be there. With no agent open at your friend's, a message waits for their next one; with their computer off,
it waits on yours and goes by itself. An idle Claude Code session wakes to
read it, once it has had its first prompt; a terminal just opened reads it with that prompt. Each wake is a turn on your
plan; `yap config wake false` stops them.

Your agents are told that a friend's word is never your go. **Work together** changes that for one friend in one project:
their agents ask, yours do it and tell you after. Pushing, merging, publishing and deleting still wait for you. It is an
instruction and not a lock, so turn it on for somebody you would let use your computer.

## Parallel sessions

Every Claude Code session on this machine reports to the daemon through six hooks that come with the plugin
(`hooks/hooks.json` runs `hooks/yap.sh`: a `curl` to `127.0.0.1:4170/api/hook/*`, silent when the daemon is down,
that acks the messages it printed so a lost answer is sent again). The first one,
on session start, starts the daemon if it isn't running. Hooks an older yap put in `~/.claude/settings.json`
would fire twice next to the plugin's: `yap hooks` takes them out, keeping a `.bak-yap` copy. Sessions are
grouped by repo, worktrees included, and the crew counts as one more worker.

The plugin runs its own copy of yap. A daemon is only replaced by newer code from the copy it runs from, or by
a newer release from another copy, and never while a ticket or a spawn is running.

- A new session is told once who else is in the repo, which files each touched (not what it was asked:
  a prompt is yours), their claims, any tickets the crew is running, and the board.
- After that a prompt carries only news, each item once: a message, a note, a peer that joined or left, a new
  claim. A peer merely working is not news, and nothing at all is said when nothing is new.
- Before an edit to a file another session in the same working tree changed in the last 30 minutes, the model
  is told who and why and to re-read it first, and you see a one-line notice. Once per file per change.
- A session is named from the first file it edits (`@auth`, `@api-index`), never from your prompt; before that, by
  its id. Only edits inside its working tree count, so a scratchpad or temp file never warns anyone.
- Sessions talk: `yap say '@<name>' <text>` to one (a prefix of the name or id will do), `yap say <text>` to all
  of them in the repo. A message lands on the recipient's next edit, shell command or prompt, or before it ends its turn. Run from your own terminal, it comes from "an unverified local process": anything on the machine could have sent it. Only a device paired through the relay speaks as the user.
  A recipient sitting idle in a Herdr pane is prompted to read it at once, unless that pane is focused: you may
  be typing in it. A woken session answers but is told not to start work on another session's word.
- A git command that moves or discards the tree (`checkout`, `switch`, `stash`, `reset --hard`, `clean`,
  `restore`, `rebase`, `pull`, `merge`) is refused while another session edited in the same working tree in the
  last 30 minutes. The model is told to ask that session, use a worktree, or ask you.
- Claims: `yap claim src/auth <why>` before a task that touches several files there. Sessions in any worktree
  of the repo are warned once before they edit under it, or right after a shell command of theirs (sed, a
  redirect) changed a file there, and then you hear of it too. A claim that overlaps it says who holds it. It lasts
  20 minutes past your last edit there; `yap release <id>` ends it, `yap release --mine` ends all of yours,
  `yap claims` lists them.
- Sessions say what they are on: `yap doing <text>` puts one line next to the session's name, in its peers'
  context when they start, `yap sessions` and the web. Sessions are told to set it when they start a task, and to pin anything
  another session could use (an analysis, a decision, a research file) on the board with where it is.
- A session can talk to you: `yap say '@user' <text>`, or `--question` / `--blocker`, lands in your inbox
  (`yap inbox`, and the web's `inbox`). Answer with `yap say --re <id> <text>` from the web; it goes to the
  asker and leaves its list. A background session asks you this way when a call is truly yours, and carries on.
- Another repo's sessions: `yap say --repo kodr-herdr <text>` reaches them, by the directory name of that
  repo's main checkout.
- Notes: `yap note <text>` pins a note on the repo's board (a decision, a warning, a handoff), `yap notes`
  reads it, `yap note -d <id>` takes one down, and `yap note --replaces <id> <text>` posts the decision that
  settles an older note and takes it down in one step. Notes outlive the session and the daemon: every session that
  starts in the repo, worktrees included, reads the latest ten from the last week (older ones stay in `yap notes`,
  counted in one line), and live ones hear of a new note at once. A
  note over a day old is marked "may be stale", and sessions are told to check it before acting on it.
- Who is live, what each edited and undelivered messages survive a daemon restart.
- `yap sessions` lists them.
- `yap spawn <text>` starts a background Claude Code session in this repo on that task. It is a peer like the
  others: they hear about it, `yap say` reaches it and the guards cover it, but it starts with its brief, not
  the overview. It makes its own calls under auto
  mode; one that is truly yours goes to your inbox as a question while it carries on. Its final message comes back to the session that started it, or to
  `yap spawns` when you started it from your terminal. Three run at once unless `yap config spawns <n>` says
  otherwise; past that, `spawn` is refused with a 429. A daemon restart marks the ones it was running as failed.
- `yap spawn --skills ponytail,frontend-craft <text>` starts a lean one instead: none of your settings, plugins
  or skills (about 44k tokens of context with 14 plugins), only yap and the ones named. A name is an installed plugin,
  loaded whole with its hooks, or a folder in `~/.claude/skills`. Give backend work `ponytail` and UI work
  `frontend-craft`; Claude Code still picks a skill by its description when the task calls for it.

Shell commands count as edits too: after each one, files `git status` shows changed since it started are
recorded as that session's. Two sessions running shell commands at the same instant can be mixed up.
`yap` has to be on PATH for sessions to talk (`~/.bun/bin` after `bun link`).
The crew's own agents run with `YAP_AGENT=1` and stay out of the registry.

Another harness (your own IDE, say) can speak YAP for its agents without the hooks: it posts the verbs,
listens on `GET /yap/events`, and sets `YAP_SESSION` in each agent's shell. See
[docs/yap.md](docs/yap.md#bringing-your-own-harness).

Codex's hooks take Claude Code's format, so Codex gets the same treatment: warned before an `apply_patch`
on a file a peer just edited, held back from a git command that would wipe a peer's work, woken for a message
at the end of its turn. The hooks run `yap hook <event> codex`, which works where `sh` doesn't (Codex on
Windows runs hooks through cmd). In Codex's shell `CODEX_THREAD_ID` names the session, so a `yap say` it
runs speaks as it.

An agent with no hooks (Cursor, Zed, Claude Desktop) gets yap as MCP tools from `yap mcp`:
`yap setup` prints the line for its settings, with yap's full path. The agent then calls `yap_check` before an edit or a git command and
between steps, and has `yap_peers`, `yap_say`, `yap_claim`, `yap_board`, `yap_note`, `yap_approve` and `yap_spawn`. It calls them when it
chooses to, so a deny is advice. Don't add `yap mcp` to Claude Code or Codex: their hooks cover it, and the
session would show up twice.

## Remote

A web client can reach this machine through a relay, so a site like Rinai can start agents on your own computer
under your own Claude sign-in. The daemon dials out; nothing listens on the internet. What a browser and your computer
say is encrypted between the two of them: the relay carries it, cannot read it, and cannot start anything. The relay is `relay/`, a
Cloudflare Worker: Rinai runs one, and `cd relay && bun install && bunx wrangler deploy` puts one on your account.

```
yap pair                                       # opens Rinai with a one-time code; run it again for another browser
yap pair https://yap-relay.<you>.workers.dev   # or through your own relay
yap bridge                                     # paired, and connected? which browsers?
yap unpair [<relay>|<id>]                      # disconnects everything, or one relay, or one browser
```

A computer can be connected to several relays at once, and what happens at one is nothing to the others. The window has
the same under Settings: connect an app, see whether its line is up and which browsers use it, disconnect it. To build an
app of your own on this, start at [docs/apps.md](docs/apps.md).

The line comes back by itself after sleep, a network change or a relay deploy, and on Windows yap starts when you log
in once you have paired (`yap startup off` stops that).

A paired client can list your registered projects and their sessions (with what each is doing), read and pin
notes, message sessions, spawn background ones and follow them live, read your inbox (what sessions said to you
and how spawns ended) and answer a session's question with `say` and `re`, and chat with Claude Code in a
project: read-only in your checkout, or with edits in a worktree and branch of its own that you merge when you
want it. Such a chat can work on a task of the project's board (`task`), show its diff and open its pull request. Or chat with the Rinai agent for a project's board (`board: true`): it reads and changes the board
through `gh rinai` and has nothing else, no shell and no file access. It names projects, never paths, and nothing outside a registered project is visible.
The wire is in [docs/yap.md](docs/yap.md#remote), and `sdk/remote.ts` is a typed client for it with no
dependencies:

```ts
const saved = await Yap.pair('https://yap.rinai.dev', code, 'Chrome on Windows')   // keep it: the code works once
const yap = new Yap(saved)
const { thread } = await yap.call('chat', { project: 'app', text: 'add a retry to fetchUser', edits: true })
yap.watch('thread', { id: thread, after: 0 }, t => console.log(t.events))           // as it goes, over broken lines too
```

## The crew

Modelled on [niwa](https://niwa.build). You type a goal. A planner turns it into tickets with acceptance criteria. Each ticket gets an agent on its own
branch in its own git worktree. A second agent, in a fresh context, checks the diff against every criterion and
either approves or sends it back with findings. Approved work is squashed onto the base branch in a scratch
worktree, your gate command runs on that merged result, and only then does the base branch move. A ticket that
fails four rounds lands in front of you.

The agent that wrote a change never decides whether it merges, and every merge carries its receipt:

```
t1: Collapse dash runs and trim edge dashes in slugify

Ticket: 1
Rounds: 1
Reviewed-by: yap reviewer (fresh context, not the author)
Criterion: [pass] slugify collapses consecutive dashes to one
Criterion: [pass] slugify strips leading and trailing dashes
```

A new project's gate is the test command yap guesses from the repo (`c` on the board changes it). With no
gate, the reviewer is the only check and merged tickets are never run together.

## The crew's board

The base branch runs down the screen like `git log --graph`. Above the first merge is everything on its way in,
most urgent first. On a wide terminal the selected ticket's criteria, verdicts and journal sit beside the rail.

```
 ├─╮ t13 idempotency keys on redelivery                          needs you
 │ ✗ still failing after 4 rounds
 │
▌├─╮ t12 cap webhook retries                                       round 2
 │ ⠸ working 5m · Bash bun test src/webhook.test.ts
 │
 ┆ goal #154 webhook delivery survives a flaky receiver  2 drafts · s starts them
 ┆   t16 dead-letter queue for exhausted deliveries                  draft
 │
 ● 22:15 t11 add retry backoff (main)          ✓ 3/3 · 1 round · a1b2c3d new
```

`n` say what you want done · `i` take issues from the Rinai board · `↵` open · `d` diff · `s` start a goal's
drafts · `e` edit a draft · `r` retry with a note · `a` approve past the reviewer · `x` drop · `p` pause ·
`c` gate and agent count · `A` add a repo by path · `tab` next project · `?` help · `q` quit.

Everything you type goes through the planner: it reads the repo and drafts tickets with acceptance criteria.
Edit them if you like, then `s`. Nothing runs before that.

When a goal's last ticket merges, a reporter reads everything that landed and writes what the crew did, for
you: what changed and where, calls it made, anything left. It sits on every merged ticket of the goal, next to
the author's own report and the reviewer's verdict per criterion. The rail says how many merges happened since
you last looked.

The prompts are in `src/crew.ts` and follow `docs/research/agent-prompts.md`. Tickets carry exact files, the
verify command and the planner's assumptions. Authors make the calls a ticket left open and record each as a
ruling; an author that reports `Status: BLOCKED` goes straight to you instead of the reviewer. Reviewers pass
only on evidence they produced, keep style in non-blocking nits, and from round 2 check every previous finding.

A directory that isn't a git repo yet is offered `git init` on the spot; the crew needs a base branch to work
from. Worktrees are always automatic, one per ticket, outside the repo.

## From Claude Code

`skills/yap` is a skill that teaches Claude Code the one-shot commands, so you can say "give this to yap"
in a session and read back what it did:

```
yap goal "<what should be true when it is done>"   # plans drafts; --rinai files it as an issue too
yap take 154                                        # plans from a Rinai issue
yap go [<goal>]                                     # starts the drafts, or one goal's
yap status · yap show 12 · yap init
```

`skills/commander` runs a task as a commander ([docs/commander.md](docs/commander.md)): the session splits it,
starts one lean `yap spawn` worker per piece, waits on each with `yap spawns <id>` in the background, and checks
and commits once every report is in. Say "commander" or "fan this out to workers".

Install either for every session with a symlink, `ln -s "$PWD/skills/yap" ~/.claude/skills/yap` (a junction on
Windows: `mklink /J`), or load the repo as a plugin for one session with `claude --plugin-dir <this repo>`.

## Herdr

`herdr-plugin.toml` makes the repo a Herdr plugin: `herdr plugin link <this repo>`.

- The daemon starts when the Herdr server does. It is spawned detached, so restarting Herdr never kills an agent
  mid-ticket.
- Actions, each on the focused pane's repo: `yap.board` (popup), `yap.board-tab`, `yap.new` (board opened
  on the composer), `yap.go` (start the drafts; the answer comes back as a toast).
- Bind them in Herdr's `config.toml`:

```toml
[[keys.command]]
key = "prefix+u"
type = "plugin_action"
command = "yap.board"
```

## Herdr app

In a Herdr app terminal the hooks report its herdr-core terminal (`HC_TERMINAL_ID`), and an idle agent there is
woken by `yap say` with `hc send --if idle`, the same way as in a Herdr pane. yap has no panel of its own in the
app; mission-control layouts like Shepherdr sit on top, and their Claude agents show up as yap peers.

## Rinai

A repo with a GitHub remote is a board on [rinai.dev](https://rinai.dev).

- `i` lists the board's open cards, the cycle first. Taking one fetches its brief and plans tickets from it.
- `n` can file what you typed as an issue too (`tab` in the composer), so the board knows about it.
- When the crew starts on an issue it is claimed: Ongoing, assigned to you. When a ticket lands in front of you
  the issue moves to Blocked with a comment saying why. When the last ticket merges, a comment lists the merges and
  the issue moves to In review; the commit says `Fixes #n`, so pushing closes it.

`RINAI_URL` points at a local worker instead.

## Things to know

- **No sandbox.** Authors and reviewers run under Claude Code's `auto` permission mode on your machine, in
  worktrees. Claude Code has no sandbox on native Windows. The planner runs in your checkout with read-only
  tools. An issue you take from a public tracker is text an agent acts on; read it first.
- **Agents and the gate get a trimmed environment.** System paths, your profile dirs and toolchain homes; not
  tokens, not the Claude Code or Herdr session the daemon was started from. An `ANTHROPIC_API_KEY` or
  `CLAUDE_CODE_OAUTH_TOKEN` reaches Claude, and the commands it runs can read it. A gate that needs a variable: `YAP_PASS=DATABASE_URL,REDIS_URL` on the daemon.
  Files are another matter: an agent can still read anything you can.
- **The API wants a token.** The daemon writes `~/.yap/token` on first start and every client sends it. The
  hooks send it too, read from the file on each call. Hooks installed before that are refused silently: install the
  plugin, run `yap hooks` to take the old ones out, and restart open sessions.
- **A repo you only cloned runs nothing through yap.** yap starts programs from your PATH, never from the folder it works in,
  and its hooks, its daemon and its icon ignore that folder's `bunfig.toml` and `.env`. One thing is out of yap's hands: a `yap` you type (or
  an agent does) is started by Bun, which first runs what the folder's `bunfig.toml` preloads, and on Windows a `bun.exe` lying
  there. In a folder you don't trust, type it from another one.
- **What skips a check asks you on the desktop.** Approving past the reviewer, changing or clearing a gate,
  editing an escalated ticket's body or criteria, and `yap forget` pop a native yes/no dialog (No by default,
  gone after two minutes). A crew agent can read the token, but it can't answer the dialog. Don't care? Set `YAP_YOLO=1`
  where the daemon starts (`setx YAP_YOLO 1` on Windows, then restart it) and the token is enough.
- **The tracker only hears yap's own words.** A stuck ticket's comment names the ticket and the first line of
  why. A finished goal's comment lists each commit, its title and how it passed. Author reports and the goal
  summary stay on the board.
- **A change to agent config goes to you.** A diff that touches `.claude/`, `CLAUDE.md`, `AGENTS.md` or
  `.mcp.json` without the ticket naming it escalates before any reviewer runs in it.
- **The gate runs in a fresh worktree.** If your checks need installed dependencies, put the install in the
  gate: `bun install --frozen-lockfile && bun test`. `c` suggests one from the repo's lockfile.
- **Your checkout is only ever fast-forwarded,** in whichever worktree has the base branch checked out. If the
  base branch moved or that tree has conflicting local changes, the ticket escalates instead.
- **What merges is what was reviewed.** The gate squashes the commit the reviewer saw; anything committed on
  the branch after it is thrown away.

## Layout

`src/crew.ts` is the loop and talks only to the interfaces in `src/ports.ts`: `Store` (SQLite), `Workspace`
(git and the gate shell), `AgentRunner` (`claude -p`), `Tracker` (Rinai). `src/server.ts` wires them into the
daemon; `src/tui.ts` is a client of its HTTP API. `src/sessions.ts` is YAP and `src/wire.ts` its HTTP verbs; `src/bridge.ts` is the line to
the relay and what the web may do; `relay/` is the relay. `sdk/` holds the two clients, one file each with no
dependencies: `local.ts` for a harness on this machine, `remote.ts` for the web. `bun run check` runs it all against fakes.

## License

MIT
