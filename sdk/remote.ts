/**
 * A yap client for a web page: one file, no imports, runs in a browser, a Worker or Bun. It holds one encrypted
 * line to the computer; the relay in between carries it and cannot read it. The wire is docs/yap.md, "The line".
 *
 *   const saved = await Yap.pair('https://yap.rinai.dev', code, 'Chrome on Windows')   // the code `yap pair` made; once
 *   localStorage.yap = JSON.stringify(saved)                                           // it holds the key: keep it here
 *
 *   const yap = new Yap(JSON.parse(localStorage.yap))
 *   yap.onStatus(s => show(s))
 *   document.addEventListener('visibilitychange', () => document.hidden || yap.wake())
 *   const { thread } = await yap.call('chat', { project: 'app', text: 'why is this slow?' })
 *   const off = yap.watch('thread', { id: thread, after: 0 }, t => draw(t.events))
 */

export interface Hello {
  protocol: 'yap'
  version: number
  verbs: string[]
  /** What it can do beyond its version: `agents`, `run`, `update`, `queue`, `images`, `held`, and so on */
  extensions?: string[]
  /** The computer's name. */
  name?: string
  /** What is installed there. The first model is the default. */
  agents?: { id: 'claude' | 'codex'; name: string; models: { id: string; name: string }[]; efforts: string[] }[]
}

export interface Project {
  name: string
  base: string
  /** The project's Rinai board, `owner/repo`, when it has a GitHub remote. */
  board?: string | null
  /** The commands that ready a worktree and run the app. Set on the computer only. */
  setup?: string
  dev?: string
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
  /** spawn: a person stopped it, so `ok` is false and it did not fail. */
  stopped?: true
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
  /** spawn: a person stopped it, so `ok` is false and it did not fail. */
  stopped?: true
  /** Its final message. */
  result?: string
  /** How many lines its log has had; one a tool call. */
  steps: number
  /** With `spawns(id)`: what it did as it went, one line a tool call (`Edit src/a.ts`), after `since`. Claude Code only. */
  log?: { n: number; at: number; line: string; you?: true }[]
}

/** One line of a chat. `n` counts up per thread. */
export interface ChatEvent {
  n: number
  at: number
  kind: 'you' | 'text' | 'tool' | 'setup' | 'done' | 'error'
  text: string
}

/** The project's app, run in a thread's worktree. */
export interface Run {
  state: 'starting' | 'running' | 'stopped' | 'failed'
  command: string
  url: string | null
  at: number
  note: string
}

/** What a thread says of its agent and its worktree. */
export interface ChatWork {
  agent?: 'claude' | 'codex'
  /** The last one asked for, or the agent's own default. */
  model?: string | null
  /** Null until one is asked for. */
  effort?: string | null
  /** The last turn was for a plan only. */
  plan?: boolean
  /** The message waiting for the turn to end well. */
  queued?: string | null
  setup?: 'none' | 'running' | 'done' | 'failed'
  run?: Run | null
  /** Commits its base has that it lacks. */
  behind?: number
}

/** A message to an agent; a new thread when none is named. */
export interface ChatStart {
  project: string
  text: string
  thread?: string
  /** A new thread that works in a worktree and branch of its own. Without it, it reads. */
  edits?: boolean
  /** A new thread with the Rinai agent for the project's board. */
  board?: boolean
  /** With `edits`: the board's task it works on. */
  task?: number
  agent?: 'claude' | 'codex'
  model?: string
  effort?: string
  /** This turn plans and changes nothing. */
  plan?: boolean
  /** Base64. Four at most, 5 MB each, png, jpeg, webp or gif. */
  images?: { name: string; type: string; data: string }[]
}

export interface ChatRead extends ChatWork {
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
  /** A patch was cut to fit one message; files and counts are complete. */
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

export interface ChatThread extends ChatWork {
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

/** What each verb answers. docs/yap.md, "Remote verbs", has what each takes. */
export interface Answers {
  'hello': Hello
  'projects': Project[]
  'sessions': Session[]
  'spawns': Spawn[]
  'spawn': { id: string }
  'notes': Note[]
  'note': Note
  'say': { id: string; to: string[]; woke: string[] }
  'inbox': Message[]
  'chat': { thread: string; queued?: boolean }
  'chat.unqueue': { text: string; images: string[] }
  'chat.read': ChatRead
  'chat.diff': ChatDiff
  'chat.pr': { number: number; url: string }
  'chat.run': Run
  'chat.run.log': { lines: { n: number; text: string }[] }
  'chat.update': { state: 'updated' | 'current' | 'conflicts'; files: string[] }
  'chat.open': {}
  'chat.stop': {}
  'chat.drop': {}
  'chats': ChatThread[]
}

/** What `watch` hands over, and what each kind is asked with. */
export interface Pushes {
  state: { sessions: Session[]; chats: ChatThread[] }
  /** `chat.read`'s answer with the events after the last ones. */
  thread: ChatRead
  log: { thread: string; lines: { n: number; text: string }[] }
}

/** What a page keeps to reach the computer again. `key` is this browser's alone: never send it anywhere. */
export type Saved = { v: 2; relay: string; device: string; name: string; id: string; token: string; key: string }

/** `on`: the computer answered. `away`: the computer is off, asleep or out of reach. `offline`: we are. `revoked`: this browser was removed. */
export type Status = 'connecting' | 'on' | 'away' | 'offline' | 'revoked'

/**
 * A refusal, from the relay or the computer. `status`: 400 bad call, 401 this browser was removed, 403 wrong or used
 * code, 409 not now (the message says why), 413 too big, 429 too many, 503 the computer is away, 504 no answer in time.
 */
export class YapError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'YapError'
  }
}

type Bytes = Uint8Array<ArrayBuffer>
type Socket = (url: string, protocols: string[]) => WebSocket
interface Call {
  text: string
  timer: ReturnType<typeof setTimeout>
  until: number
  done: Promise<any>
  resolve(answer: any): void
  reject(e: YapError): void
}
interface Watcher {
  kind: keyof Pushes
  id?: string
  after: number
  fn: (data: any) => void
}

const V = 2
const T = { hello: 1, welcome: 2, sealed: 3, pair: 4, paired: 5 }
/** JSON in one frame, and in one message. */
const PIECE = 256 * 1024
const MOST = 32 * 1024 * 1024
/** How often the line is felt for, and how long a check of it may take. */
const BEAT = 20_000
const CHECK = 4000
/** How long a dial, or a computer that should be there, may take to answer. */
const PATIENCE = 10_000
/** How long a call that was on its way waits for a computer that just left to come back: a restart takes a second. */
const GRACE = 3000
const DAY = 24 * 60 * 60_000
const HELD_BYTES = 1024 * 1024

/** The line from this browser to one computer. It connects by itself, and again whenever it breaks, until `close`. */
export class Yap {
  status: Status = 'connecting'
  private heard: Set<(s: Status) => void> = new Set()
  private pushes: Set<(kind: string, data: unknown) => void> = new Set()
  private ws: WebSocket | null = null
  private session: Sealed | null = null
  private calls = new Map<string, Call>()
  private watchers: Watcher[] = []
  private asked = false
  private closed = false
  private tries = 0
  /** When anything last came down the line, and when a `ping` that has had no answer yet went out. */
  private last = 0
  private pinged = 0
  private queued = 0
  private beaten = 0
  private timers: Partial<Record<'dial' | 'beat' | 'patience' | 'check' | 'grace', ReturnType<typeof setTimeout>>> = {}
  private socket: Socket
  private now: () => number

  constructor(
    readonly saved: Saved,
    io: { socket?: Socket; now?: () => number } = {},
  ) {
    this.socket = io.socket ?? ((url, protocols) => new WebSocket(url, protocols))
    this.now = io.now ?? Date.now
    this.beaten = this.now()
    this.dial()
    this.beat()
  }

  /**
   * Trade the code `yap pair` made, `<device>.<code>.<secret>` (or the link it is in), for what `new Yap` takes. It
   * works once. `me` is what the computer calls this browser, like "Chrome on Windows".
   */
  static async pair(relay: string, code: string, me: string): Promise<Saved> {
    relay = relay.replace(/\/$/, '')
    // Three parts and no more: the relay chose the middle one, and could put a secret of its own in the computer's place.
    const [device, short, secret, more] = code.trim().replace(/^.*#pair=/, '').split('.')
    const bytes = /^[\w-]{43}$/.test(secret ?? '') ? unb64(secret) : null
    if (!/^[0-9a-f]{16}$/.test(device) || !/^[0-9a-f]{8}$/.test(short ?? '') || !bytes || more !== undefined) throw new YapError(400, 'that is not a whole code: copy all of it from the computer')
    const { id, token } = await http<{ id: string; token: string }>(`${relay}/claim`, 'POST', undefined, JSON.stringify({ v: V, device, code: short }))
    const key = await meet(relay, device, id, token, bytes, me)
    // Only a line that worked is worth keeping, and the computer hears of this browser on it.
    const saved: Saved = { v: V, relay, device, name: '', id, token, key: b64(key) }
    const yap = new Yap(saved)
    try {
      await yap.send('ping', {}, { timeout: 15_000 })
      return { ...saved, name: yap.computer }
    } finally {
      yap.close()
    }
  }

  /** The computer's name, from its own mouth once the line is up. */
  private computer = ''

  onStatus(fn: (s: Status) => void): () => void {
    this.heard.add(fn)
    return () => void this.heard.delete(fn)
  }

  /** What the computer says unasked, by kind: what `watch` hands over, and anything newer than this client. */
  onPush(fn: (kind: string, data: unknown) => void): () => void {
    this.pushes.add(fn)
    return () => void this.pushes.delete(fn)
  }

  private set(s: Status) {
    if (this.status === s) return
    this.status = s
    for (const fn of [...this.heard]) guard(() => fn(s))
  }

  // Calls.

  /**
   * Ask the computer something. With the computer away it is refused at once with 503. A line that breaks meanwhile
   * is no matter: the call is asked again with the same id, and the computer does what it asks once. So a call that
   * failed with 503 or 504 can be asked again with the same `id`, and never happens twice.
   */
  call<K extends keyof Answers>(verb: K, body?: object, o?: { id?: string; timeout?: number }): Promise<Answers[K]>
  call<T>(verb: string, body?: object, o?: { id?: string; timeout?: number }): Promise<T>
  call(verb: string, body: object = {}, o: { id?: string; timeout?: number } = {}): Promise<unknown> {
    if (this.status === 'away') return Promise.reject(new YapError(503, 'the computer is away'))
    return this.send(verb, body, o)
  }

  private send(verb: string, body: object, o: { id?: string; timeout?: number } = {}): Promise<any> {
    if (this.closed) return Promise.reject(new YapError(400, 'this line was closed'))
    if (this.status === 'revoked') return Promise.reject(new YapError(401, 'this browser was removed from the computer: connect it again'))
    const id = o.id ?? fresh()
    if (!/^[\w-]{8,64}$/.test(id)) return Promise.reject(new YapError(400, 'an id is 8 to 64 letters, digits, - and _'))
    const had = this.calls.get(id)
    if (had) return had.done
    const text = JSON.stringify({ id, verb, body })
    // UTF-8 is at most three bytes a character; count only when it could matter.
    if (text.length * 3 > MOST && utf8(text).length > MOST) return Promise.reject(new YapError(413, 'that is too big to send: 32 MB at most'))
    // Images on a slow line: 100 KB a second is slow enough.
    const wait = o.timeout ?? 30_000 + text.length / 100
    const call = { text, until: this.now() + wait } as Call
    call.done = new Promise((resolve, reject) => Object.assign(call, { resolve, reject }))
    call.timer = setTimeout(() => this.fail(id, new YapError(504, 'the computer did not answer in time')), wait)
    this.calls.set(id, call)
    if (this.session?.up) this.post(this.session, text)
    return call.done
  }

  private fail(id: string, e: YapError) {
    const c = this.calls.get(id)
    if (!c) return
    this.calls.delete(id)
    clearTimeout(c.timer)
    c.reject(e)
  }

  private failAll(e: YapError) {
    for (const id of [...this.calls.keys()]) this.fail(id, e)
  }

  // Watching.

  /**
   * Hear of changes as they happen, from the first answer on. It goes on over a broken line, from where it was. A
   * line follows one thread and one log at a time: the last one watched.
   */
  watch(kind: 'state', o: null, fn: (data: Pushes['state']) => void): () => void
  watch(kind: 'thread', o: { id: string; after: number }, fn: (data: Pushes['thread']) => void): () => void
  watch(kind: 'log', o: { id: string; after: number }, fn: (data: Pushes['log']) => void): () => void
  watch(kind: keyof Pushes, o: { id: string; after: number } | null, fn: (data: any) => void): () => void {
    const w: Watcher = { kind, id: o?.id, after: o?.after ?? 0, fn }
    this.watchers.push(w)
    this.ask()
    return () => {
      this.watchers = this.watchers.filter(x => x !== w)
      this.ask()
    }
  }

  /** Tell the computer what is watched now. Once for all that changed in this turn. */
  private ask() {
    if (this.asked) return
    this.asked = true
    queueMicrotask(() => {
      this.asked = false
      const s = this.session
      if (!s?.up) return
      const one = (kind: keyof Pushes) => {
        const id = this.watchers.filter(w => w.kind === kind).at(-1)?.id
        const all = this.watchers.filter(w => w.kind === kind && w.id === id)
        return id === undefined ? null : { id, after: Math.min(...all.map(w => w.after)) }
      }
      this.post(s, JSON.stringify({ id: fresh(), verb: 'watch', body: { state: this.watchers.some(w => w.kind === 'state') || null, thread: one('thread'), log: one('log') } }))
    })
  }

  private pushed(kind: keyof Pushes, data: any) {
    for (const w of [...this.watchers]) {
      if (w.kind !== kind) continue
      if (kind === 'state') {
        guard(() => w.fn(data))
        continue
      }
      if (w.id !== data.thread) continue
      // Two may watch one thread from different places: each gets what is after its own.
      const list = kind === 'thread' ? 'events' : 'lines'
      const news = (data[list] as { n: number }[]).filter(e => e.n > w.after)
      if (kind === 'log' && !news.length) continue
      w.after = news.at(-1)?.n ?? w.after
      guard(() => w.fn({ ...data, [list]: news }))
    }
  }

  // For a computer that is away.

  /**
   * Leave a `chat` start with the relay, sealed, for when the computer is back: 24 hours, 1 MB. It runs once, and
   * `call('chat', body, { id })` with the same id gets its answer afterwards.
   */
  async hold(body: object, id = fresh()): Promise<{ id: string; until: number }> {
    const at = this.now()
    const iv = random(12)
    const key = await aes(await derive(unb64(this.saved.key), new Uint8Array(0), `yap/2 held ${this.saved.device}.${this.saved.id}`))
    const box = await seal(key, iv, utf8(`yap/2 held ${this.saved.device}.${this.saved.id} ${id}`), utf8(JSON.stringify({ at, until: at + DAY, body })))
    if (box.length > HELD_BYTES) throw new YapError(413, 'too big to keep for later: 1 MB at most')
    await this.relay(`/${id}`, 'PUT', join(iv, box))
    return { id, until: at + DAY }
  }

  /** This browser's starts the computer has not taken yet. */
  held(): Promise<{ id: string; at: number; until: number }[]> {
    return this.relay('', 'GET')
  }

  /** Cancel one. 409 or 404 once the computer has it. */
  async unhold(id: string): Promise<void> {
    await this.relay(`/${encodeURIComponent(id)}`, 'DELETE')
  }

  private relay<T>(path: string, method: string, body?: Bytes) {
    return http<T>(`${this.saved.relay}/d/${this.saved.device}/held${path}`, method, this.saved.token, body)
  }

  // The line.

  /** The page came back, or the network did: check the line now rather than at the next beat. */
  wake(): void {
    if (this.closed || this.status === 'revoked') return
    if (!this.ws) {
      this.tries = 0
      return this.dial()
    }
    if (this.ws.readyState !== 1 || this.timers.check) return
    const ws = this.ws
    const s = this.session
    const at = this.now()
    // It may have died long ago, and nobody can say it is on until it answers.
    if (at - this.last > 2 * BEAT && (this.status === 'on' || this.status === 'away')) this.set('connecting')
    let relay = false
    this.pinged ||= at
    this.throughRelay = () => {
      relay = true
      if (s?.up) return
      this.stop('check')
      // The computer was not there before either, and is not being waited for.
      if (this.status === 'connecting' && !this.timers.patience) this.set('away')
    }
    write(ws, 'ping')
    if (s?.up)
      this.send('ping', {}, { timeout: CHECK }).then(
        () => {
          if (this.session !== s) return
          this.stop('check')
          this.set('on')
        },
        () => {},
      )
    let going = ws.bufferedAmount
    const check = () =>
      this.after('check', CHECK, () => {
        if (this.ws !== ws) return
        // Images still going out: the question waits behind them.
        if (ws.bufferedAmount && ws.bufferedAmount !== going) {
          going = ws.bufferedAmount
          return check()
        }
        if (!relay && this.last <= at) return this.lost(ws, 0)
        // The relay is there and the computer is not, whatever the relay thinks. Say hello again in case it is only slow.
        if (this.session === s && s?.up) {
          this.set('away')
          this.leaving()
          this.hello()
        }
      })
    check()
  }
  private throughRelay: (() => void) | null = null

  close(): void {
    this.closed = true
    for (const k of Object.keys(this.timers) as 'dial'[]) this.stop(k)
    this.failAll(new YapError(400, 'this line was closed'))
    this.watchers = []
    this.heard.clear()
    this.pushes.clear()
    this.session = null
    const ws = this.ws
    this.ws = null
    if (ws) guard(() => ws.close())
  }

  private after(name: keyof Yap['timers'], ms: number, fn: () => void) {
    this.stop(name)
    this.timers[name] = setTimeout(() => (delete this.timers[name], fn()), ms)
  }
  private stop(name: keyof Yap['timers']) {
    clearTimeout(this.timers[name])
    delete this.timers[name]
  }

  private beat() {
    this.after('beat', BEAT, () => {
      const now = this.now()
      // The machine slept, or the page did.
      const slept = now - this.beaten > 4 * BEAT
      this.beaten = now
      const ws = this.ws
      if (slept) this.wake()
      else if (ws?.readyState === 1) {
        // A page in the background beats once a minute, so what counts is a ping with no answer, not the silence. One
        // that waits behind images still going out is not late either.
        const going = ws.bufferedAmount > 0 && ws.bufferedAmount !== this.queued
        if (this.pinged && !going && now - this.pinged > BEAT / 2) this.lost(ws, 0)
        else {
          if (going) this.pinged = 0
          if (!this.pinged) {
            this.pinged = now
            write(ws, 'ping')
          }
        }
        this.queued = ws.bufferedAmount
      }
      this.beat()
    })
  }

  private dial() {
    this.stop('dial')
    if (this.closed || this.ws) return
    let ws: WebSocket
    try {
      ws = this.socket(`${this.saved.relay.replace(/^http/, 'ws')}/line?device=${this.saved.device}`, ['yap.2', `yap.t.${this.saved.token}`])
    } catch {
      return this.again()
    }
    this.ws = ws
    ws.binaryType = 'arraybuffer'
    this.pinged = this.queued = 0
    let queue: Promise<unknown> = Promise.resolve()
    // Until the relay has said whether the computer is there.
    this.after('patience', PATIENCE, () => this.lost(ws))
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.last = this.now()
      this.set('connecting')
    }
    ws.onerror = () => {}
    ws.onclose = e => {
      if (this.ws !== ws) return
      if (e.code === 4401) this.revoked()
      else this.lost(ws)
    }
    ws.onmessage = e => {
      if (this.ws !== ws) return
      this.last = this.now()
      if (typeof e.data !== 'string') {
        // One at a time, in order: opening one takes a moment.
        const frame = new Uint8Array(e.data as ArrayBuffer)
        queue = queue.then(() => (this.ws === ws ? this.read(frame) : undefined)).catch(() => this.lost(ws))
        return
      }
      if (e.data === 'pong') {
        this.pinged = 0
        this.throughRelay?.()
        this.throughRelay = null
        return
      }
      let m: any
      try {
        m = JSON.parse(e.data)
      } catch {
        return
      }
      if (m?.k !== 'computer') return
      this.stop('patience')
      if (m.on) {
        if (this.status !== 'away') this.set('connecting')
        this.hello()
      } else {
        this.tries = 0
        this.session = null
        this.set('away')
        this.leaving()
      }
    }
  }

  /** This socket is done with, whether or not it ever says it closed. */
  private lost(ws: WebSocket, wait?: number) {
    if (this.ws !== ws) return
    this.ws = null
    this.session = null
    this.throughRelay = null
    for (const k of ['patience', 'check', 'grace'] as const) this.stop(k)
    guard(() => ws.close())
    this.set('offline')
    this.again(wait)
  }

  private again(wait?: number) {
    if (this.closed) return
    this.set('offline')
    // Half of it by chance, so a relay that restarts is not met by every browser at once.
    const most = Math.min(1000 * 2 ** this.tries++, 30_000)
    this.after('dial', wait ?? most * (0.5 + Math.random() / 2), () => this.dial())
  }

  private revoked() {
    const ws = this.ws
    this.ws = null
    this.session = null
    for (const k of Object.keys(this.timers) as 'dial'[]) this.stop(k)
    if (ws) guard(() => ws.close())
    this.failAll(new YapError(401, 'this browser was removed from the computer: connect it again'))
    this.set('revoked')
  }

  /** The computer went with calls unanswered. It may only be restarting; past that they are told. */
  private leaving() {
    if (this.calls.size) this.after('grace', GRACE, () => this.status === 'on' || this.failAll(new YapError(503, 'the computer went away before it answered')))
  }

  private hello() {
    const ws = this.ws
    if (!ws) return
    const mine = random(32)
    this.session = new Sealed(unb64(this.saved.key), `${this.saved.device}.${this.saved.id}`, mine)
    write(ws, join(new Uint8Array([V, T.hello]), mine))
    // The relay says it is there. If it does not answer it is asleep or gone, whatever the relay says.
    this.after('patience', PATIENCE, () => {
      this.set('away')
      this.leaving()
    })
  }

  private async read(frame: Bytes) {
    const s = this.session
    if (!s) return
    if (frame[0] !== V) throw new Error('not this version')
    if (frame[1] === T.welcome) {
      // An answer to an earlier hello.
      if (s.ready || !s.mine.every((b, i) => b === frame[2 + i])) return
      if (frame.length !== 66) throw new Error('not a welcome')
      return s.start(frame.slice(34))
    }
    if (frame[1] !== T.sealed) throw new Error('not a frame')
    // Sealed for a connection from before this hello.
    if (!s.ready) return
    const text = await s.open(frame)
    if (text === null || this.session !== s) return
    // A page puts these in links. One that is not a web address, `javascript:` say, would run there: it gets ''.
    const m = JSON.parse(text, (k, v) => (k === 'url' && typeof v === 'string' && !/^https?:\/\//i.test(v) ? '' : v))
    if (m.hi) {
      // Sealed under both nonces: it is the computer, and it is there now.
      s.up = true
      this.computer = String(m.hi.name ?? '')
      this.tries = 0
      this.stop('patience')
      this.stop('grace')
      this.set('on')
      this.post(s, JSON.stringify({ id: fresh(), verb: 'ping' }))
      const now = this.now()
      for (const [id, c] of [...this.calls]) {
        // After a long sleep the clock on it may not have rung yet, and its answer may be forgotten.
        if (now >= c.until) this.fail(id, new YapError(504, 'the computer did not answer in time'))
        else this.post(s, c.text)
      }
      return this.ask()
    }
    if (m.push) {
      for (const fn of [...this.pushes]) guard(() => fn(m.push, m.data))
      return this.pushed(m.push, m.data)
    }
    const c = this.calls.get(m.id)
    if (!c) return
    this.calls.delete(m.id)
    clearTimeout(c.timer)
    if (m.error !== undefined) c.reject(new YapError(m.status ?? 400, m.error))
    else c.resolve(m.answer)
  }

  private post(s: Sealed, text: string) {
    const ws = this.ws
    s.out = s.out
      .then(async () => {
        for (const piece of pieces(utf8(text))) {
          const frame = await s.seal(piece)
          if (this.session !== s || this.ws !== ws || !ws) return
          write(ws, frame)
        }
      })
      .catch(() => {})
  }
}

/** A listener that throws is its own trouble, not the line's. */
const guard = (fn: () => void) => {
  try {
    fn()
  } catch (e) {
    console.error(e)
  }
}
/** A socket that is closing throws; its close says the rest. */
const write = (ws: WebSocket, data: string | Bytes) => {
  try {
    ws.send(data)
  } catch {}
}

async function http<T>(url: string, method: string, token?: string, body?: string | Bytes): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, { method, body, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}) } })
  } catch {
    throw new YapError(503, 'the relay is out of reach: check your connection')
  }
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok) throw new YapError(res.status, data?.error ?? `the relay said ${res.status}`)
  return data as T
}

// The crypto. The computer's half is src/line.ts.

const enc = new TextEncoder()
const utf8 = (s: string) => enc.encode(s) as Bytes
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n)) as Bytes
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) as Bytes
const fresh = () => b64(random(16))
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)) as Bytes
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
/** A first byte that says whether more comes, then the piece. */
function* pieces(all: Bytes) {
  for (let at = 0; at === 0 || at < all.length; at += PIECE) yield join(new Uint8Array([at + PIECE < all.length ? 1 : 0]), all.subarray(at, at + PIECE))
}

async function derive(ikm: Bytes, salt: Bytes, info: string) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) }, k, 256)) as Bytes
}
const aes = (key: Bytes) => crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
const seal = async (key: CryptoKey, iv: Bytes, aad: Bytes, data: Bytes) => new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data)) as Bytes
const open = async (key: CryptoKey, iv: Bytes, aad: Bytes, data: Bytes) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data)) as Bytes
/** The counter as a nonce: 12 bytes, big-endian. */
const counted = (n: number) => {
  const iv = new Uint8Array(12) as Bytes
  new DataView(iv.buffer).setBigUint64(4, BigInt(n))
  return iv
}

/** One connection: a key each way, from this browser's key and a nonce from both ends, and a counter each way. */
class Sealed {
  ready = false
  /** The computer has proved it is there. */
  up = false
  out: Promise<unknown> = Promise.resolve()
  private tx!: CryptoKey
  private rx!: CryptoKey
  private sent = 0
  private got = 0
  private parts: Bytes[] = []
  private size = 0

  constructor(
    private key: Bytes,
    private whose: string,
    readonly mine: Bytes,
  ) {}

  async start(theirs: Bytes) {
    const salt = join(this.mine, theirs)
    this.tx = await aes(await derive(this.key, salt, `yap/2 to computer ${this.whose}`))
    this.rx = await aes(await derive(this.key, salt, `yap/2 to browser ${this.whose}`))
    this.ready = true
  }

  async seal(piece: Bytes) {
    const head = new Uint8Array([V, T.sealed]) as Bytes
    return join(head, await seal(this.tx, counted(this.sent++), head, piece))
  }

  /** The message this frame completes, or null when more is to come. Throws on anything but the next frame. */
  async open(frame: Bytes) {
    const plain = await open(this.rx, counted(this.got), frame.slice(0, 2), frame.subarray(2))
    this.got++
    this.parts.push(plain.subarray(1))
    this.size += plain.length - 1
    if (this.size > MOST) throw new Error('too much in one message')
    if (plain[0]) return null
    const whole = new TextDecoder('utf-8', { fatal: true }).decode(join(...this.parts))
    this.parts = []
    this.size = 0
    return whole
  }
}

/** First contact: an ephemeral key from each end, both proved with the link's secret, make this browser's key. */
function meet(relay: string, device: string, id: string, token: string, secret: Bytes, me: string): Promise<Bytes> {
  const whose = `${device}.${id}`
  return new Promise<Bytes>((resolve, reject) => {
    const ws = new WebSocket(`${relay.replace(/^http/, 'ws')}/line?device=${device}`, ['yap.2', `yap.t.${token}`])
    ws.binaryType = 'arraybuffer'
    let over = false
    const end = (e: YapError | null, key?: Bytes) => {
      if (over) return
      over = true
      clearTimeout(timer)
      guard(() => ws.close())
      if (key) resolve(key)
      else reject(e)
    }
    const no = (why: string, status = 503) => end(new YapError(status, `${why}. Make a new code on the computer and try again`))
    const timer = setTimeout(() => no('the computer did not answer', 504), 15_000)
    let mine: CryptoKeyPair | undefined
    let ours: Bytes
    ws.onerror = () => {}
    ws.onclose = () => no('the computer did not take this code', 403)
    ws.onmessage = async e => {
      try {
        if (typeof e.data === 'string') {
          const m = e.data === 'pong' ? null : JSON.parse(e.data)
          if (m?.k !== 'computer' || mine) return
          if (!m.on) return no('the computer went away')
          mine = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])) as CryptoKeyPair
          ours = new Uint8Array((await crypto.subtle.exportKey('raw', mine.publicKey)) as ArrayBuffer)
          const head = join(new Uint8Array([V, T.pair]), ours)
          return write(ws, join(head, await seal(await aes(await derive(secret, ours, `yap/2 pair ${whose}`)), counted(0), head, utf8(me.slice(0, 80)))))
        }
        const frame = new Uint8Array(e.data as ArrayBuffer)
        if (!ours || frame[0] !== V || frame[1] !== T.paired) throw new Error('not an answer')
        const theirs = frame.slice(2, 67)
        const their = await crypto.subtle.importKey('raw', theirs, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
        const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: their }, mine!.privateKey, 256)) as Bytes
        const [ikm, salt] = [join(shared, secret), join(ours, theirs)]
        // Opens only if the computer, holding the secret, saw our key and sent this one.
        await open(await aes(await derive(ikm, salt, `yap/2 paired ${whose}`)), counted(0), frame.slice(0, 67), frame.subarray(67))
        end(null, await derive(ikm, salt, `yap/2 key ${whose}`))
      } catch {
        no('what answered was not the computer', 403)
      }
    }
  })
}
