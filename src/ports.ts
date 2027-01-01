export type Status = 'draft' | 'todo' | 'working' | 'review' | 'gate' | 'merged' | 'escalated' | 'dropped'

export interface Project {
  id: number
  name: string
  path: string
  base: string
  /** Shell command run on the merged result. Empty = review is the only gate. */
  gate: string
  workers: number
  running: boolean
  /** Runs once in a chat's new worktree, before its agent starts. Set on this computer only. */
  setup?: string
  /** Runs the project's app, on the port in `PORT`. Set on this computer only. */
  dev?: string
  /** `owner/repo` on the tracker, when the repo has a GitHub remote. */
  tracker: string | null
  /** A gate command guessed from the repo, offered when `gate` is empty. */
  hint: string
}

export interface Goal {
  id: number
  project_id: number
  text: string
  /** `dropped`: handed on the board, then taken back before any of it started. */
  status: 'planning' | 'ready' | 'failed' | 'dropped'
  note: string
  /** The tracker issue this goal came from or was filed as. */
  issue: number | null
  /** The issue in full, for the planner. */
  brief: string
  /** Brought in by the board's crew label, not by a human's `yap take`: taking the label off drops it. */
  handed?: boolean
  /** The agent session that handed the goal over: the summary goes to it when the goal lands. */
  asker?: string
  /** What the crew did, written for the person who asked, once every ticket has merged. */
  summary: string
}

export interface Ticket {
  id: number
  project_id: number
  goal_id: number | null
  title: string
  body: string
  criteria: string[]
  /** Ticket ids that must be merged (or dropped) first. */
  deps: number[]
  status: Status
  round: number
  /** Rounds left before the ticket escalates to a human. */
  tries: number
  findings: string[]
  /** The author's own report from its latest round. */
  summary: string
  /** Why an escalated ticket needs a human. */
  note: string
  /** A human approved past the reviewer: the run goes straight to the gate, and the merge records it. */
  override: boolean
  sha: string | null
  updated: number
}

export interface Event {
  id: number
  project_id: number
  ticket_id: number | null
  ts: number
  kind: 'plan' | 'claim' | 'submit' | 'verdict' | 'gate' | 'merge' | 'escalate' | 'human' | 'tracker' | 'digest'
  data: Record<string, unknown>
}

/** A note on a repo's board: what Claude Code sessions (or the user) leave for whoever works there next. */
export interface Note {
  id: number
  /** The repo's shared git dir, normalized, so every worktree of it shares one board. */
  repo: string
  ts: number
  author: string
  text: string
}

export interface Store {
  projects(): Project[]
  addProject(p: Omit<Project, 'id'>): Project
  patchProject(id: number, patch: Partial<Project>): void
  /** The project and its goals, tickets and journal. */
  removeProject(id: number): void
  goals(): Goal[]
  addGoal(g: Omit<Goal, 'id'>): Goal
  patchGoal(id: number, patch: Partial<Goal>): void
  tickets(): Ticket[]
  addTicket(t: Omit<Ticket, 'id' | 'updated'>): Ticket
  patchTicket(id: number, patch: Partial<Ticket>): void
  log(project_id: number, ticket_id: number | null, kind: Event['kind'], data?: Event['data']): void
  events(filter: { ticket_id?: number; project_id?: number; limit?: number }): Event[]
  addNote(n: Omit<Note, 'id'>): Note
  /** Newest first. */
  notes(repo: string): Note[]
  /** Every repo's, newest first. */
  allNotes(): Note[]
  /** False when the repo has no such note. */
  removeNote(repo: string, id: number): boolean
  /** Live Claude Code sessions, each an opaque JSON blob by session id. */
  sessions(): string[]
  saveSession(id: string, data: string): void
  dropSession(id: string): void
  /** Background sessions yap started, each an opaque JSON blob, oldest first. */
  spawns(): string[]
  saveSpawn(id: string, data: string): void
  /** Chat threads from the web, each an opaque JSON blob. */
  chats(): string[]
  saveChat(id: string, data: string): void
  dropChat(id: string): void
  /** What a browser's call was answered, by its id; `data` null while it runs. Null when there was no such call. */
  answer(browser: string, id: string): { data: string | null } | null
  saveAnswer(browser: string, id: string, at: number, data: string | null): void
  dropAnswers(before: number): void
  /** Messages left for whoever works in a repo next, each an opaque JSON blob, oldest first. */
  waiting(): string[]
  saveWaiting(id: string, data: string): void
  dropWaiting(id: string): void
  /** Messages sessions left for the user, each an opaque JSON blob, oldest first. */
  /** What sessions told each other and the person, oldest first. */
  said(): string[]
  /** Adds one and lets go of all but the last `keep`. */
  saveSaid(data: string, keep: number): void
  userMessages(): string[]
  /** Adds one and drops all but the newest `keep`. */
  saveUserMessage(id: string, data: string, keep: number): void
  /** A machine-wide setting kept where only the daemon writes it (a value set behind a desktop confirmation). */
  setting(key: string): string | null
  setSetting(key: string, value: string): void
}

export interface Ran {
  ok: boolean
  log: string
}

/** One file of a working tree's changes. */
export interface Change {
  path: string
  /** The path it was renamed from. */
  from?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  additions: number
  deletions: number
  binary: boolean
  /** Unified hunks, from the first `@@`; empty when there are none (binary, a pure rename, an empty file). */
  patch: string
}

/** Git worktrees plus the one shell command the gate runs in them. */
export interface Workspace {
  /** What is at this path. */
  at(path: string): 'nothing' | 'file' | 'folder'
  /** Whether the repo `repo` is has a commit. */
  begun(repo: string): Promise<boolean>
  /** The repo a directory sits in, or null. */
  root(dir: string): Promise<string | null>
  /** The working tree a directory sits in and the repo's shared git dir (one per repo, across worktrees), or null. */
  where(dir: string): Promise<{ top: string; common: string } | null>
  /** Modified and untracked files in a working tree, absolute, with their modification times. */
  changed(top: string): Promise<{ path: string; mtime: number }[]>
  /** A commit of the working tree as it is, untracked files included, on top of HEAD; null when there is no HEAD. */
  snapshot(top: string): Promise<string | null>
  /** Files that would conflict merging commits `a` and `b`, [] when they merge cleanly, null when git can't tell. */
  conflicts(dir: string, a: string, b: string): Promise<string[] | null>
  /** Make `dir` a repo with one commit, so the crew has a base to branch from. One that is a repo gets the commit. */
  init(dir: string): Promise<void>
  /** Current branch of a repo, or null if `repo` isn't one. */
  branch(repo: string): Promise<string | null>
  /** `owner/repo` of the GitHub remote, or null. */
  slug(repo: string): Promise<string | null>
  /** The repo's first commit, which every clone and fork has too. Throws, with what to do, when it can't be known. */
  first(repo: string): Promise<string>
  /** A plausible gate command for the repo, or ''. */
  gateHint(repo: string): string
  /** Ensure `dir` is a worktree of `repo` on `branch`, created from `base` if new. */
  worktree(repo: string, dir: string, branch: string, base: string): Promise<void>
  /** Merge `base` into the worktree's branch. False = conflicts were left in the tree. */
  mergeBase(dir: string, base: string): Promise<boolean>
  commitAll(dir: string, message: string): Promise<Ran>
  diff(repo: string, base: string, branch: string): Promise<string>
  /**
   * A worktree as it is (commits, uncommitted changes, untracked files) against its merge base with `base`, without
   * touching its index. `head` is its commit, `commits` how many it has since the merge base and
   * `messages` what they say, oldest first.
   */
  changes(dir: string, base: string): Promise<{ head: string; commits: number; messages: string[]; uncommitted: boolean; files: Change[] }>
  /** The commit a chat's branch is measured against and updated from: `base` here, or on origin when that is ahead. `fetch` asks origin first. */
  tip(dir: string, base: string, fetch?: boolean): Promise<string>
  /** How many commits `tip` has that the worktree lacks. Local and cheap. */
  behind(dir: string, tip: string): Promise<number>
  /**
   * Fetch, and merge `base` into a clean worktree. On conflicts `files` are the ones, and the tree is as it was, or
   * holds the half-done merge with `leave`.
   */
  update(dir: string, base: string, leave?: boolean): Promise<{ state: 'updated' | 'current' | 'conflicts'; files: string[] }>
  /** Commit everything in a worktree for an agent that can't, with no hook run. `sha` when there was something. Refuses a merge with conflicts in it, `left` being the files. */
  commit(dir: string, message: string): Promise<Ran & { sha?: string; left?: string[] }>
  /** Push the commit to `branch` on origin, and what it keeps in Git LFS. Runs no hook, never forces and never prompts; gives up after five minutes. */
  push(dir: string, sha: string, branch: string): Promise<Ran>
  /** The pull request for `branch` on `slug`, opened when it has none yet. */
  pull(slug: string, pr: { branch: string; base: string; title: string; body: string }): Promise<{ number: number; url: string }>
  /** Throw away uncommitted changes in a worktree, and with `to`, reset its branch to that commit. */
  discard(dir: string, to?: string): Promise<void>
  /** The commit a worktree has checked out. */
  head(dir: string): Promise<string>
  /** The commit on `base` whose receipt names ticket `id`, or null. */
  landed(repo: string, base: string, id: number): Promise<string | null>
  /** Squash `branch` onto `base` in the scratch worktree. `sha` is set when it committed. */
  squash(repo: string, scratch: string, base: string, branch: string, message: string): Promise<Ran & { sha?: string }>
  exec(dir: string, command: string): Promise<Ran>
  /** Fast-forward `base` to `sha`. Fails rather than clobbering if `base` moved or the checkout is dirty. */
  advance(repo: string, base: string, sha: string): Promise<Ran>
  /** Remove a worktree, and its branch when one is named. */
  cleanup(repo: string, dir: string, branch?: string): Promise<void>
}

export interface AgentRun {
  cwd: string
  prompt: string
  /** Read and search tools only. The planner runs in the user's own checkout, so it gets nothing else. */
  readOnly?: boolean
  /** JSON Schema the agent must answer with; the answer lands in `data`. */
  schema?: object
  signal?: AbortSignal
  onActivity?: (line: string) => void
  /** A session id: the agent joins YAP as a peer under it, where the crew's own agents stay out. */
  peer?: string
  /** Which agent runs it, on the user's own plan for it. Claude Code when not said. */
  agent?: Agent
  /** The agent's own names for these; its default when not said. */
  model?: string
  effort?: string
  /**
   * A chat turn: the agent keeps the session and every later turn resumes it. Claude Code takes `session` as its name
   * on the first; Codex names its own and says it through `onSession`.
   */
  chat?: { session: string; resume: boolean; system: string; onSession?: (id: string) => void }
  /** A folder of the chat's own outside the worktree, which it may use: attached images, and Codex's temp files. */
  tmp?: string
  /** Paths in `tmp` to show the agent with the prompt. */
  images?: string[]
  /**
   * The run's only tools: this MCP server's, and no built-in one (no Read, no Bash). Nothing asks, nothing else
   * runs, and no settings file widens it.
   */
  only?: { name: string; command: string; args: string[] }
  /** Each piece of text the agent says, as it says it. */
  onText?: (text: string) => void
  /**
   * A lean run (Claude Code only): none of the user's settings, plugins or skills, only yap and these, each an
   * installed plugin's name or a skill in `~/.claude/skills`.
   */
  skills?: string[]
}

export type Agent = 'claude' | 'codex'

/** An agent installed here, as a browser offers it. The first model is its default. */
export interface AgentInfo {
  id: Agent
  name: string
  models: { id: string; name: string }[]
  efforts: string[]
}

export interface AgentRunner {
  run(o: AgentRun): Promise<{ ok: boolean; text: string; data?: any }>
}

export interface Card {
  number: number
  title: string
  column: string
  priority: string
  cycle: boolean
  /** When the issue last changed, as the tracker says it. */
  updated_at?: string
}

/** An issue board the crew can read from, file to, and report back on. */
export interface Tracker {
  /** Open cards, what the board is doing now first. */
  cards(repo: string): Promise<Card[]>
  /** One issue in full, as markdown. */
  brief(repo: string, n: number): Promise<string>
  file(repo: string, title: string, body: string): Promise<Card>
  /** Take the issue: in progress, assigned to the user. */
  claim(repo: string, n: number): Promise<void>
  move(repo: string, n: number, column: 'in-review' | 'blocked'): Promise<void>
  comment(repo: string, n: number, text: string): Promise<void>
  /** Open cards carrying `label`. Throws when the board can't be read whole: an empty answer means none. */
  handed(repo: string, label: string): Promise<Card[]>
  /** Who last put `label` on the issue, or null when that can't be read. */
  labeler(repo: string, n: number, label: string): Promise<string | null>
  /** Comments on the issue since `since`, oldest first. `writes`: by somebody who may write to the repo. `agent`: whose agent wrote it, when it says so. */
  comments(repo: string, n: number, since: number): Promise<{ id: number; by: string; writes: boolean; agent?: string; text: string; at: number }[]>
  /** The login the tracker acts as: the person this machine works for. */
  me(): Promise<string>
}

/** The terminal multiplexer the sessions run in, when there is one: Herdr, or the Herdr app's herdr-core. */
export interface Panes {
  /**
   * Submit `text` as a prompt to the session if it sits idle where nobody is typing. `terminal`: its herdr-core
   * terminal, when the hooks reported one. False if it can't.
   */
  wake(s: { id: string; terminal?: string; busy?: boolean; at?: number }, text: string, person?: boolean): Promise<boolean>
}

/** The person at the screen, asked somewhere a crew agent holding the API token can't answer for them. */
export interface Human {
  confirm(question: string): Promise<boolean>
}
