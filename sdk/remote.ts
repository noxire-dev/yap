/**
 * A YAP client for the web side of the relay: one file, no dependencies, runs in a browser, a Worker, Bun or
 * Node 18+. The wire is in docs/yap.md, "Remote".
 *
 *   const yap = await Yap.claim('https://yap-relay.example.workers.dev', '<device>.<code>')
 *   localStorage.yap = JSON.stringify(yap)          // { relay, device, token }: keep it, the code works once
 *   const { id } = await yap.spawn('app', 'add a retry to fetchUser')
 *   const done = await yap.wait(id)
 *   console.log(done.ok, done.result)
 *
 *   const again = Yap.from(JSON.parse(localStorage.yap))
 */

export interface Hello {
  protocol: 'yap'
  version: number
  verbs: string[]
  /** What it can do beyond version 1: `task-chat` is `chat` with a task, `chatDiff` and `chatPr`. */
  extensions?: string[]
}

export interface Project {
  name: string
  base: string
  /** The project's Rinai board, `owner/repo`, when it has a GitHub remote. */
  board?: string | null
}

export interface Session {
  project: string
  /** First 8 characters of its id; `say` takes this or its name. */
  id: string
  /** From the first file it edited, `''` until then. */
  name: string
  /** Last heard from, ms since the epoch. */
  at: number
  /** Files it edited, relative to its working tree. */
  files: string[]
  /** What it said it is working on, in its own words. */
  doing?: string
  /** Mid-turn. Absent until a hook has said; an interrupted turn reports no end, so read it beside `at`. */
  busy?: boolean
  /** Its questions and blockers to the user nobody has answered; `say` with `re` answers one. */
  unanswered: { id: string; kind: 'question' | 'blocker'; text: string }[]
}

/** In the user's inbox: a session's message to the user, or the end of a background session the user started. */
export interface Message {
  project: string
  id: string
  /** Only goes up; pass the highest you have as `since`. */
  seq: number
  /** `question` and `blocker` wait for a `say` with `re`; `spawn` is a background session ending, `ok` how. */
  kind: 'say' | 'question' | 'blocker' | 'spawn'
  /** `session @name`, as the agents call it. */
  from: string
  /** The session's id; a `say` with `to` set to it reaches it. */
  sender: string
  text: string
  at: number
  re?: string
  ok?: boolean
}

export interface Spawn {
  project: string
  id: string
  name: string
  task: string
  /** The session that asked, or `''` for the user. */
  from: string
  started: number
  /** Set once it ended. */
  done?: number
  ok?: boolean
  /** Its final message. */
  result?: string
  /** How many lines its log has had; one a tool call. */
  steps: number
  /** With `spawns(id)`: what it did as it went, one line a tool call (`Edit src/a.ts`), after `since`. Claude Code only. */
  log?: { n: number; at: number; line: string }[]
}

/** One line of a chat. `n` counts up per thread. */
export interface ChatEvent {
  n: number
  at: number
  kind: 'you' | 'text' | 'tool' | 'done' | 'error'
  text: string
}

export interface ChatRead {
  thread: string
  project: string
  /** The thread's worktree branch when it may edit, else null. */
  branch: string | null
  /** A board chat's board: the Rinai agent for it. */
  board?: string | null
  /** The board's task it was started for. */
  task: number | null
  /** The branch it started from, which its diff and pull request are against. */
  base: string
  pr: { number: number; url: string } | null
  busy: boolean
  events: ChatEvent[]
}

/** An edits thread's worktree against its merge base with `base`: commits, uncommitted changes, untracked files. */
export interface ChatDiff {
  base: string
  branch: string
  commits: number
  /** What the commits say, oldest first. Absent from a yap before 2026-12-27's second release. */
  messages?: string[]
  uncommitted: boolean
  additions: number
  deletions: number
  /** A patch was cut to fit the relay's message; files and counts are complete. */
  truncated: boolean
  files: {
    path: string
    /** The path it was renamed from. */
    from?: string
    status: 'added' | 'modified' | 'deleted' | 'renamed'
    additions: number
    deletions: number
    binary: boolean
    /** Unified hunks from the first `@@`; empty when there are none, or when it was cut. */
    patch: string
  }[]
}

export interface ChatThread {
  thread: string
  project: string
  branch: string | null
  /** A board chat's board: the Rinai agent for it. */
  board?: string | null
  task: number | null
  base: string
  pr: { number: number; url: string } | null
  busy: boolean
  at: number
  title: string
}

export interface Note {
  id: number
  ts: number
  author: string
  text: string
}

/** A refusal from the relay or the machine. `status`: 400 bad call, 401 bad token, 409 not now (the message says why), 429 too many running, 503 machine offline, 504 no answer in time. */
export class YapError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'YapError'
  }
}

/** Any fetch: the global one, a test double, a Worker service binding. */
type Fetch = (url: string, init: RequestInit) => Promise<Response>

export class Yap {
  constructor(
    readonly relay: string,
    readonly device: string,
    readonly token: string,
    private fetcher: Fetch = (url, init) => fetch(url, init),
  ) {
    this.relay = relay.replace(/\/$/, '')
  }

  /** Trade the pairing string `yap pair` printed (`<device>.<code>`) for a client. Works once. */
  static async claim(relay: string, pairing: string, fetcher: Fetch = (url, init) => fetch(url, init)) {
    const [device, code] = pairing.trim().split('.')
    const { token } = await call<{ token: string }>(fetcher, `${relay.replace(/\/$/, '')}/claim`, { device, code })
    return new Yap(relay, device, token, fetcher)
  }

  /** A client from what `JSON.stringify(yap)` kept. */
  static from(saved: { relay: string; device: string; token: string }, fetcher?: Fetch) {
    return new Yap(saved.relay, saved.device, saved.token, fetcher)
  }

  toJSON() {
    return { relay: this.relay, device: this.device, token: this.token }
  }

  private verb<T>(name: string, body: object = {}) {
    return call<T>(this.fetcher, `${this.relay}/d/${this.device}/${name}`, body, this.token)
  }

  /** The protocol version the machine speaks, and the verbs it takes. */
  hello() {
    return this.verb<Hello>('hello')
  }

  /** The repos the user registered with yap. Every other call names one of these. */
  projects() {
    return this.verb<Project[]>('projects')
  }

  /** Live agent sessions in those projects. */
  sessions() {
    return this.verb<Session[]>('sessions')
  }

  /** Background sessions started since the daemon did, newest first. `id` picks one, with its `log` after line `since`. */
  spawns(id?: string, since = 0) {
    return this.verb<Spawn[]>('spawns', id ? { id, since } : {})
  }

  notes(project: string) {
    return this.verb<Note[]>('notes', { project })
  }

  /** Pin a note on the project's board; every session there hears of it. */
  note(project: string, text: string) {
    return this.verb<Note>('note', { project, text })
  }

  /**
   * Message one session (`to`: its name or id, a prefix will do) or all of them in the project. `re`: the id of a
   * session's question or blocker this answers; with no `to` it goes to the asker and clears the question.
   */
  say(project: string, text: string, to?: string, o: { re?: string; kind?: 'question' | 'blocker' } = {}) {
    return this.verb<{ id: string; to: string[]; woke: string[] }>('say', { project, text, to, ...o })
  }

  /** What sessions said to the user, and how background sessions ended, oldest first, after `since` (a `seq`); in one project, or all. */
  inbox(since = 0, project?: string) {
    return this.verb<Message[]>('inbox', { since, project })
  }

  /** Start a background agent session in the project on `task`. It runs on the user's machine. */
  spawn(project: string, task: string) {
    return this.verb<{ id: string }>('spawn', { project, text: task })
  }

  /**
   * A message in a chat with Claude Code on the machine; a new thread when none is named. Read-only in the project,
   * unless the thread starts with `edits`: then it runs in a worktree and `yap/chat-*` branch of its own. With
   * `task` too (a new edits thread only), it works on that task of the project's board, on `yap/<task>-<thread>`.
   */
  chat(project: string, text: string, o: { thread?: string; edits?: boolean; board?: boolean; task?: number } = {}) {
    return this.verb<{ thread: string }>('chat', { project, text, ...o })
  }

  /** The thread's events after `after` (0 for all), and whether it is still answering. Poll it while `busy`. */
  chatRead(thread: string, after = 0) {
    return this.verb<ChatRead>('chat.read', { thread, after })
  }

  /** What an edits thread has changed so far, committed or not. */
  chatDiff(thread: string) {
    return this.verb<ChatDiff>('chat.diff', { thread })
  }

  /**
   * Push the thread's branch and open its pull request; again, push and get the same one. 409 while it answers, or
   * with nothing committed, or uncommitted changes. 504: still pushing, so ask again, or watch `pr` in `chatRead`.
   */
  chatPr(thread: string, title: string, body = '') {
    return this.verb<{ number: number; url: string }>('chat.pr', { thread, title, body })
  }

  /** Stop the turn running in the thread. */
  chatStop(thread: string) {
    return this.verb<{}>('chat.stop', { thread })
  }

  /** Forget the thread; an edits thread's worktree and branch go too, unmerged work with them. */
  chatDrop(thread: string) {
    return this.verb<{}>('chat.drop', { thread })
  }

  /** Chat threads, newest first, each titled by its first message. */
  chats(project?: string) {
    return this.verb<ChatThread[]>('chats', project ? { project } : {})
  }

  /**
   * Poll until the spawned session ends, and return how it did. `onLine` hears each line of its log once, as it
   * goes. Rides out the machine dropping off for a while.
   */
  async wait(id: string, { every = 3000, timeout = 30 * 60_000, onLine }: { every?: number; timeout?: number; onLine?: (line: string) => void } = {}) {
    const until = Date.now() + timeout
    let since = 0
    for (;;) {
      const s = await this.verb<Spawn[]>('spawns', { id, since }).then(
        ([s]) => s ?? Promise.reject(new YapError(400, `no spawn ${id} on this machine`)),
        e => (e instanceof YapError && (e.status === 503 || e.status === 504) ? null : Promise.reject(e)),
      )
      for (const l of s?.log ?? []) if (l.n > since) (onLine?.(l.line), (since = l.n))
      if (s?.done) return s
      if (Date.now() > until) throw new YapError(504, `spawn ${id} still running after ${timeout} ms`)
      await new Promise(r => setTimeout(r, every))
    }
  }
}

async function call<T>(fetcher: Fetch, url: string, body: object, token?: string): Promise<T> {
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok) throw new YapError(res.status, data?.error ?? `${res.status} ${res.statusText}`)
  return data as T
}
