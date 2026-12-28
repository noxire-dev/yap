import { hostname } from 'node:os'
import type { Chats } from './chat'
import { Session, T, V, b64, hex, join, meet, random, unb64, unhold, who } from './line'
import type { Project, Store } from './ports'
import { PROTOCOL, type Sessions, norm } from './sessions'

/** What the relay knows this computer by. */
export interface Pairing {
  relay: string
  device: string
  secret: string
}

/**
 * A pairing code from the relay. A machine it already knows asks for one more, so a second browser never cuts off the
 * first; one it doesn't (another relay, unpaired there, or a relay from before /code) becomes a new machine.
 */
export async function pair(relay: string, had: Pairing | null, ask: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<Pairing & { code: string }> {
  if (had?.relay === relay) {
    const r = await ask(`${relay}/code`, { method: 'POST', headers: { authorization: `Bearer ${had.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ device: had.device }) })
    if (r.ok) return whole({ relay, device: had.device, secret: had.secret, code: ((await r.json()) as { code: string }).code })
    // Anything but "I don't know you" is trouble: a new machine now would drop every browser there is.
    if (r.status !== 401 && r.status !== 404) throw new Error(`${named(relay)} gave no code (${r.status}). Try again in a moment.`)
  }
  const r = await ask(`${relay}/pair`, { method: 'POST' })
  if (!r.ok) throw new Error(`${named(relay)} gave no code (${r.status}). Try again in a moment.`)
  const { device, secret, code } = (await r.json()) as { device: string; secret: string; code: string }
  return whole({ relay, device, secret, code })
}

/** A relay as a person knows it. */
const named = (relay: string) => (relay === RINAI ? 'Rinai' : new URL(relay).host)
const away = (relay: string) => new Error(`Can't reach ${named(relay)}. Check this computer's internet and try again.`)

/** The link's secret goes behind what the relay sent: a relay that sent more than its two parts could put one it knows in its place. */
function whole(p: Pairing & { code: string }) {
  if (typeof p.secret !== 'string' || !/^[0-9a-f]{16}$/.test(p.device) || !/^[0-9a-f]{8}$/.test(p.code)) throw new Error('the relay did not answer with a pairing code')
  return p
}

/** The most one answer of the relay may be: a held start is 1 MB and a nonce. */
const ANSWER = 1024 * 1024 + 64 * 1024

/**
 * Every request to the relay. It is taken at its word and no further: sent on elsewhere, it could reach what only this
 * computer can, and an answer without an end would fill its memory.
 */
const careful = (ask: typeof fetch) => async (url: string, init: RequestInit = {}) => {
  const r = await ask(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(60_000) })
  const parts: Uint8Array[] = []
  let size = 0
  // Leaving the loop hangs up.
  for await (const part of (r.body ?? []) as AsyncIterable<Uint8Array>) {
    if ((size += part.length) > ANSWER) throw new Error('the relay said more than it has to say')
    parts.push(part)
  }
  return new Response([204, 304].includes(r.status) ? null : join(...parts), { status: r.status })
}

/** The socket to the relay. Bun's WebSocket at the edge; a fake in the check. */
export interface Line {
  binaryType?: string
  send(data: string | Uint8Array<ArrayBuffer>): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: (() => void) | null
}
export type Dial = (url: string, secret: string) => Line
type Later = (fn: () => void, ms: number) => void

export const dial: Dial = (url, secret) => new WebSocket(url, { headers: { authorization: `Bearer ${secret}` } } as any) as unknown as Line

/**
 * What a web client may do on this machine, by YAP verb. Every call names a project the user registered, never
 * a path; sessions and spawns outside registered projects are not shown. The user is the sender: whoever holds a
 * token for this machine was given it by the user.
 */
export function remote(sessions: Sessions, projects: () => Project[], chats?: Chats) {
  const project = (name: unknown) => {
    const p = projects().find(p => p.name === name)
    if (!p) throw new Error(`no project ${name}; yap's projects here are ${projects().map(p => p.name).join(', ') || 'none'}`)
    return p
  }
  const whose = (path: string) => projects().find(p => norm(path) === norm(p.path))?.name
  const text = (b: any) => String(b.text ?? '')
  const word = (v: unknown) => (v == null || v === '' ? undefined : String(v))
  const verbs: Record<string, (b: any) => unknown> = {
    hello: async () => ({
      ...PROTOCOL,
      version: 2,
      name: hostname(),
      agents: chats ? await chats.agents() : [],
      verbs: Object.keys(verbs),
      extensions: ['board', 'spawn', 'doing', 'inbox', 'held', ...(chats ? ['chat', 'board-chat', 'task-chat', 'agents', 'run', 'update', 'queue', 'images'] : [])],
    }),
    projects: () => projects().map(p => ({ name: p.name, base: p.base, board: p.tracker ?? null, setup: p.setup ?? '', dev: p.dev ?? '' })),
    sessions: () =>
      sessions
        .list()
        .flatMap(s =>
          whose(s.repo)
            ? [{ project: whose(s.repo), id: s.id.slice(0, 8), name: s.name, at: s.at, files: s.files, ...(s.doing ? { doing: s.doing } : {}), ...(s.busy === undefined ? {} : { busy: s.busy }), unanswered: s.unanswered.filter(q => q.to.includes('the user')).map(({ id, kind, text }) => ({ id: id.slice(0, 8), kind, text })) }]
            : [],
        ),
    inbox: b => {
      const mine = projects().filter(p => !b.project || p.name === b.project)
      if (b.project && !mine.length) project(b.project)
      return sessions.inbox(Number(b.since) || 0, mine.map(p => norm(p.path))).map(({ repo, ...m }) => ({ ...m, project: whose(repo) }))
    },
    spawns: b =>
      sessions
        .spawns(typeof b.id === 'string' && b.id ? b.id : undefined, Number(b.since) || 0)
        .flatMap(s => (whose(s.cwd) ? [{ ...s, cwd: undefined, project: whose(s.cwd) }] : [])),
    notes: async b => (await sessions.notes(project(b.project).path)).map(({ repo, ...n }) => n),
    note: b => sessions.note({ cwd: project(b.project).path, text: text(b), user: true }),
    say: b =>
      sessions.say({
        cwd: project(b.project).path,
        text: text(b),
        to: typeof b.to === 'string' ? b.to : undefined,
        kind: typeof b.kind === 'string' ? b.kind : undefined,
        re: typeof b.re === 'string' ? b.re : undefined,
        user: true,
      }),
    spawn: b => sessions.spawn({ cwd: project(b.project).path, text: text(b), user: true }),
  }
  // Chat: a Claude Code or Codex session the web talks to, read-only in the project, or with edits in a worktree of its own.
  if (chats) {
    verbs.chat = b =>
      chats.say(project(b.project), text(b), typeof b.thread === 'string' ? b.thread : undefined, b.board === true ? 'board' : b.edits === true ? 'edits' : 'read', b.task ?? null, {
        agent: word(b.agent),
        model: word(b.model),
        effort: word(b.effort),
        plan: b.plan === true,
        images: b.images,
      })
    // A thread is reached through its project: once the user removes the project, its threads are gone from the web.
    const mine = (b: any) => (project(chats.projectOf(String(b.thread))), String(b.thread))
    verbs['chat.read'] = b => chats.read(mine(b), Number(b.after) || 0)
    verbs['chat.diff'] = b => chats.diff(mine(b))
    verbs['chat.pr'] = b => chats.pr(mine(b), project(chats.projectOf(String(b.thread))), String(b.title ?? ''), String(b.body ?? ''))
    verbs['chat.unqueue'] = b => chats.unqueue(mine(b))
    verbs['chat.run'] = b => {
      if (typeof b.on !== 'boolean') throw new Error('on is true or false')
      return chats.app(mine(b), project(chats.projectOf(String(b.thread))), b.on)
    }
    verbs['chat.run.log'] = b => chats.log(mine(b), Number(b.after) || 0)
    verbs['chat.update'] = b => chats.update(mine(b), b.fix === true)
    verbs['chat.open'] = b => chats.open(mine(b), b.in)
    verbs['chat.stop'] = b => chats.stop(mine(b))
    verbs['chat.drop'] = b => chats.drop(mine(b), project(chats.projectOf(String(b.thread))).path)
    verbs.chats = b => {
      const names = new Set(projects().map(p => p.name))
      return chats.list(b.project === undefined ? undefined : project(b.project).name).filter(t => names.has(t.project))
    }
  }
  return async (verb: string, body: unknown) => {
    const fn = verbs[verb]
    if (!fn) throw new Error(`no remote verb ${verb}; there are ${Object.keys(verbs).join(', ')}`)
    return fn(body && typeof body === 'object' ? body : {})
  }
}

/** What a line to the relay hears. */
export interface Ear {
  /** The line is up: whoever was on the last one says hello again. */
  up(): void
  down(): void
  /** The relay's own words, which anyone who owns it can say. */
  told(m: { k?: string; conn?: string; id?: string }): void
  /** A browser's frame, sealed: the relay could not read it, and may have done anything else to it. */
  frame(conn: string, frame: Uint8Array<ArrayBuffer>): void
}

/** How often the line says `ping`; the relay's QUIET is two and a half of these. */
export const BEAT = 20_000

/**
 * Holds the line to the relay open and carries sealed frames over it. Reconnects on its own, backing off to 15 s, so a
 * relay deploy or a sleeping laptop costs nothing but the time it was away. A socket that died in its
 * sleep never says so: it is given up when the relay has been silent for two heartbeats.
 */
export class Bridge {
  private line: Line | null = null
  private wait = 1000
  private stopped = false
  private heard = 0
  connected = false

  constructor(
    readonly pairing: Pairing,
    private ear: Ear,
    private open: Dial = dial,
    private later: Later = (fn, ms) => void setTimeout(fn, ms),
    private now: () => number = Date.now,
  ) {
    this.connect()
    this.later(() => this.beat(), BEAT)
  }

  private beat() {
    if (this.stopped) return
    if (this.line && this.now() - this.heard > 2 * BEAT) this.drop(this.line, 0)
    else if (this.connected) this.say('ping')
    this.later(() => this.beat(), BEAT)
  }

  private say(data: string | Uint8Array<ArrayBuffer>) {
    try {
      if (this.connected) this.line!.send(data)
    } catch {
      // It is closing; its close dials again.
    }
  }

  /** Done with this socket, whether or not it ever says it closed. */
  private drop(line: Line, wait: number) {
    if (this.line !== line || this.stopped) return
    this.line = null
    if (this.connected) {
      this.connected = false
      this.ear.down()
    }
    line.close()
    this.later(() => this.connect(), wait)
  }

  private connect() {
    if (this.stopped) return
    const url = `${this.pairing.relay.replace(/^http/, 'ws').replace(/\/$/, '')}/connect?v=2&device=${this.pairing.device}`
    const line = (this.line = this.open(url, this.pairing.secret))
    line.binaryType = 'arraybuffer'
    this.heard = this.now()
    line.onopen = () => {
      if (this.line !== line) return line.close()
      this.connected = true
      this.wait = 1000
      this.heard = this.now()
      this.say('ping')
      this.ear.up()
    }
    line.onclose = () => {
      if (this.line !== line) return
      this.drop(line, this.wait)
      this.wait = Math.min(this.wait * 2, 15_000)
    }
    line.onmessage = e => {
      if (this.line !== line || this.stopped) return
      this.heard = this.now()
      if (e.data === 'pong') return
      if (typeof e.data !== 'string') {
        const all = new Uint8Array(e.data as ArrayBuffer)
        if (all.length > 8) this.ear.frame(hex(all.subarray(0, 8)), all.slice(8))
        return
      }
      let m
      try {
        m = JSON.parse(e.data)
      } catch {
        return
      }
      if (m && typeof m === 'object') this.ear.told(m)
    }
  }

  /** A sealed frame to one browser's socket. */
  send(conn: string, frame: Uint8Array) {
    this.say(join(Buffer.from(conn, 'hex'), frame))
  }

  /** `end`: that socket's line broke, close it. `revoke`: that browser is not one of ours. */
  tell(m: { k: 'end'; conn: string } | { k: 'revoke'; id: string }) {
    this.say(JSON.stringify(m))
  }

  stop() {
    this.stopped = true
    this.connected = false
    this.line?.close()
  }
}

/** The relay `yap pair` uses when none is named, and the page it opens. The page is ours to say, never the relay's: the link carries the secret. */
const RINAI = 'https://yap.rinai.dev'
const PAGES: Record<string, string> = { [RINAI]: 'https://rinai.dev/agents' }
/** How long a link works. The relay's own limit is the same. */
export const OFFER = 10 * 60_000
/** Answers outlive a held start's day by an hour, so nothing sealed for later is still good once its answer is forgotten. */
const KEEP = 25 * 60 * 60_000
/** Calls that change nothing: asked again they are simply answered again. Any other verb is taken to change something. */
const READS = new Set(['ping', 'watch', 'hello', 'projects', 'sessions', 'inbox', 'spawns', 'notes', 'chats', 'chat.read', 'chat.diff', 'chat.run.log', 'friend.hi', 'friend.state', 'friend.got', 'friend.bye'])

const oops = (status: number, why: string) => Object.assign(new Error(why), { status })
const ID = /^[\w-]{8,64}$/
/** Browser windows at once. Nobody has so many; a relay could say so, and each takes memory. */
const MANY = 100
/** And of one browser, so that none takes the places of the rest. */
const EACH = 20

/** A browser that may reach this computer. */
interface Browser {
  id: string
  name: string
  /** Its key, base64url: only it and this computer have it. */
  key: string
  at: number
  /** 0 until it first came through on its own key. */
  seen: number
}
/** ~/.yap/bridge.json. */
interface Paired extends Pairing {
  /** The page a pairing link opens, for a relay that is not Rinai's. */
  page?: string
  browsers?: Browser[]
}
interface Socket {
  conn: string
  id: string
  /** Frames are opened one at a time, in the order they came. */
  queue: Promise<unknown>
  /** And sealed so. */
  out: Promise<unknown>
  session: Session | null
  /** It has said something only the browser could. */
  proven: boolean
  watch: { state?: true; thread?: { id: string; after: number }; log?: { id: string; after: number } }
  /** What the last push said, so the same thing is not said twice. */
  last: { state?: string; thread?: string }
}

/**
 * The browsers paired with this computer through one relay: who they are, what they ask, what they watch and what they left for later.
 * Nothing here trusts the relay. It is told who connects, and what it says is only ever a reason to answer less.
 */
export class Links {
  private bridge: Bridge | null = null
  private paired: Paired | null = null
  private offered: { secret: Uint8Array<ArrayBuffer>; until: number } | null = null
  /** Counts the offers taken back, so one still being made knows it was. */
  private taken = 0
  private sockets = new Map<string, Socket>()
  /** Calls still running, so one asked again waits for the first. */
  private running = new Map<string, Promise<Answered>>()
  private pulling: Promise<void> | null = null
  private pullAgain = false
  private ticking = false
  private soon = new Set<string>()
  private later: Later
  private now: () => number
  private ask: ReturnType<typeof careful>
  /** A start that will not open is worth one line in the log, however many the relay brings. */
  private said = false

  constructor(
    private o: {
      /** Where the pairing and the browsers' keys are kept. */
      file: { load(): string | null; save(text: string | null): void }
      store: Pick<Store, 'answer' | 'saveAnswer' | 'dropAnswers'>
      /** What a verb does: `remote()`. `from`: the browser that asks; none when yap looks for all that watch. */
      answer: (verb: string, body: unknown, from: string) => Promise<unknown>
      /** Asks the person at this computer, and throws unless they say yes. */
      vouch: (question: string) => Promise<unknown>
      /** Throws at a call that is not to be answered at all, before anything is written down about it. */
      admit?: (verb: string, from: string) => void
      /** Whether another relay calls somebody that. The ids are the relays' own, and one could take a name that is another's. */
      taken?: (id: string) => boolean
      /** What to ask them, where it is not a browser that comes in. */
      question?: () => string
      /** This computer's name, as a person knows it. */
      name: string
      /** Hears of a thread that changed. Without it a watched thread is looked at once a second. */
      on?: (fn: (thread: string) => void) => unknown
      changed?: () => void
      ask?: typeof fetch
      dial?: Dial
      later?: Later
      now?: () => number
    },
  ) {
    this.later = o.later ?? ((fn, ms) => void setTimeout(fn, ms))
    this.now = o.now ?? Date.now
    this.ask = careful(o.ask ?? fetch)
    try {
      const p = JSON.parse(o.file.load() ?? 'null')
      if (p?.relay && p.device && p.secret) this.paired = p
    } catch (e) {
      console.error('the pairing could not be read:', e)
    }
    o.on?.(thread => this.changed(thread))
    this.connect()
  }

  private connect() {
    this.bridge?.stop()
    this.sockets.clear()
    this.bridge = null
    if (!this.paired) return
    const { relay, device, secret } = this.paired
    this.bridge = new Bridge(
      { relay, device, secret },
      {
        up: () => (this.sockets.clear(), this.o.changed?.()),
        down: () => (this.sockets.clear(), this.o.changed?.()),
        told: m => this.told(m),
        frame: (conn, frame) => this.frame(conn, frame),
      },
      this.o.dial,
      this.later,
      this.now,
    )
  }

  private save() {
    this.o.file.save(this.paired && JSON.stringify(this.paired))
    this.o.changed?.()
  }

  knows(id: string) {
    return !!this.who(id)
  }

  private who(id: string) {
    return this.paired?.browsers?.find(b => b.id === id)
  }

  // What the window and the command line ask.

  status() {
    return { relay: this.paired?.relay ?? null, page: this.paired ? (this.paired.page ?? PAGES[this.paired.relay] ?? null) : null, connected: !!this.bridge?.connected, name: this.o.name }
  }

  list() {
    const on = new Set([...this.sockets.values()].filter(s => s.proven).map(s => s.id))
    return (this.paired?.browsers ?? []).filter(b => b.seen).map(b => ({ id: b.id, name: b.name, at: b.at, seen: on.has(b.id) ? this.now() : b.seen, on: on.has(b.id) }))
  }

  /**
   * A link for one more browser, once the person at this computer said yes: whoever has it speaks as them, and any agent
   * here can ask for one. It works once, for ten minutes, and a new one replaces it.
   */
  async offer(relay?: string, page?: string): Promise<{ link: string | null; code: string; until: number }> {
    relay = trim(relay || this.paired?.relay || RINAI)
    if (!/^https?:\/\/[^\s"#@]+$/.test(relay)) throw new Error('a relay is a URL, like https://relay.example.com')
    if (page && !/^https?:\/\/[^\s"#@]+$/.test(page)) throw new Error('a page is a URL, like https://example.com/agents')
    const taken = this.taken
    const there = await this.ask(`${relay}/`).catch(() => null)
    if (!there || there.status >= 500) throw away(relay)
    const about = (await there.json().catch(() => null)) as { protocol?: string; version?: number } | null
    if (about?.protocol !== 'yap' || !(about.version! >= 2)) throw new Error(`${relay} is not a relay this yap can use. If it should be one, it may need an update.`)
    await this.o.vouch(this.question(relay, page))
    const cancelled = () => {
      if (this.taken !== taken) throw oops(409, 'You cancelled this code.')
    }
    cancelled()
    const { code, ...pairing } = await pair(relay, this.paired, this.ask)
    cancelled()
    const had = this.paired
    // The same computer keeps its browsers. As a new one, unpaired at the relay meanwhile, none of them could reach it.
    const stays = had?.device === pairing.device
    this.paired = {
      ...pairing,
      page: page ?? (stays ? had.page : undefined),
      // One that began to pair and never came through is forgotten.
      browsers: stays ? (had.browsers ?? []).filter(b => b.seen || this.now() - b.at < OFFER) : [],
    }
    this.save()
    if (!stays || !this.bridge) this.connect()
    const secret = random(32)
    this.offered = { secret, until: this.now() + OFFER }
    const whole = `${pairing.device}.${code}.${b64(secret)}`
    const opens = this.paired.page ?? PAGES[relay]
    return { link: opens ? `${opens}#pair=${whole}` : null, code: whole, until: this.offered.until }
  }

  /** The code that is out, or about to be, lets nobody in any more. */
  withdraw() {
    this.taken++
    this.offered = null
  }

  private question(relay: string, page?: string) {
    // The page is handed the link, so one that is not Rinai's is named, whoever chose it and whenever.
    const opens = page ?? this.paired?.page
    return [
      this.o.question?.() ?? 'Let one more browser reach this computer? It can start agents in your projects and talk to them as you.',
      ...(relay === RINAI ? [] : [`It connects through ${relay}.`]),
      ...(opens ? [`The page that connects it: ${opens}`] : []),
    ].join('\n\n')
  }

  /** This browser is out: its key is gone from here, so it is out whether or not the relay ever hears of it. */
  remove(id: string) {
    if (!this.who(id)) throw oops(404, 'no such browser')
    this.paired!.browsers = this.paired!.browsers!.filter(b => b.id !== id)
    for (const s of this.sockets.values()) if (s.id === id) this.sockets.delete(s.conn)
    this.save()
    this.bridge?.tell({ k: 'revoke', id })
  }

  /** Forget the relay and every browser. False when the relay could not be told. */
  async unpair() {
    if (!this.paired) throw new Error('this computer is not paired')
    const { relay, device, secret } = this.paired
    this.bridge?.stop()
    this.bridge = this.paired = this.offered = null
    this.sockets.clear()
    this.save()
    return this.ask(`${relay}/d/${device}`, { method: 'DELETE', headers: { authorization: `Bearer ${secret}` } }).then(r => r.ok, () => false)
  }

  stop() {
    this.bridge?.stop()
  }

  // The line.

  private told(m: { k?: string; conn?: string; id?: string }) {
    if (m.k === 'open' && /^[0-9a-f]{16}$/.test(m.conn ?? '') && /^[0-9a-f]{16}$/.test(m.id ?? '')) {
      // Removed while the relay was out of reach. With a link out it may be the newcomer.
      if (!this.who(m.id!) && !(this.offered && this.now() < this.offered.until)) return this.bridge?.tell({ k: 'revoke', id: m.id! })
      if (!this.sockets.has(m.conn!) && (this.sockets.size >= MANY || [...this.sockets.values()].filter(s => s.id === m.id).length >= EACH)) return
      this.sockets.set(m.conn!, { conn: m.conn!, id: m.id!, queue: Promise.resolve(), out: Promise.resolve(), session: null, proven: false, watch: {}, last: {} })
    }
    if (m.k === 'close' && m.conn) {
      const s = this.sockets.get(m.conn)
      this.sockets.delete(m.conn)
      const b = s?.proven && this.who(s.id)
      if (b) {
        b.seen = this.now()
        this.save()
      }
    }
    if (m.k === 'held') this.pull()
  }

  private frame(conn: string, frame: Uint8Array<ArrayBuffer>) {
    const s = this.sockets.get(conn)
    if (!s) return
    s.queue = s.queue.then(async () => {
      if (this.sockets.get(conn) !== s) return
      try {
        await this.read(s, frame)
      } catch {
        // Not the next frame this browser sealed. Nothing after it on this socket can be trusted: it starts over.
        if (this.sockets.get(conn) !== s) return
        this.sockets.delete(conn)
        this.bridge?.tell({ k: 'end', conn })
      }
    })
  }

  private async read(s: Socket, frame: Uint8Array<ArrayBuffer>) {
    const p = this.paired
    if (!p) return
    if (frame[0] !== V) throw new Error('not this version')
    if (frame[1] === T.pair) return this.meet(s, frame)
    if (frame[1] === T.hello) {
      const b = this.who(s.id)
      // Removed here while the relay was out of reach.
      if (!b) return this.bridge?.tell({ k: 'revoke', id: s.id })
      if (frame.length !== 34) throw new Error('not a hello')
      const [theirs, ours] = [frame.slice(2), random(32)]
      const session = await Session.start(unb64(b.key), who(p.device, s.id), theirs, ours)
      Object.assign(s, { session, proven: false, watch: {}, last: {} })
      this.bridge?.send(s.conn, join(new Uint8Array([V, T.welcome]), theirs, ours))
      return this.say(s, { hi: { name: this.o.name, at: this.now() } })
    }
    if (frame[1] !== T.sealed) throw new Error('not a frame')
    // Sealed for a connection this computer no longer has; the browser is about to say hello.
    if (!s.session) return
    const message = await s.session.open(frame)
    if (!s.proven) {
      s.proven = true
      const b = this.who(s.id)
      if (b) {
        b.seen = this.now()
        this.save()
      }
    }
    if (message === null) return
    const m = JSON.parse(message)
    // Not awaited: one long call does not hold up the rest.
    void this.call(s, m)
  }

  /** First contact: proof of the link's secret, once. */
  private async meet(s: Socket, frame: Uint8Array<ArrayBuffer>) {
    const offered = this.offered
    if (!offered || this.now() >= offered.until) throw new Error('no link is out')
    // The relay names the newcomer, and must not name it after a browser that is here: its key would be lost.
    if (this.who(s.id) || this.o.taken?.(s.id)) throw new Error('already paired')
    const met = await meet(offered.secret, who(this.paired!.device, s.id), frame)
    // Two at once: the first one had it.
    if (this.offered !== offered) throw new Error('that link was used')
    this.offered = null
    ;(this.paired!.browsers ??= []).push({ id: s.id, name: met.name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 80) || 'a browser', key: b64(met.key), at: this.now(), seen: 0 })
    this.save()
    this.bridge?.send(s.conn, met.reply)
  }

  private say(s: Socket, message: object) {
    const { session } = s
    const text = JSON.stringify(message)
    return (s.out = s.out.then(async () => {
      if (!session || s.session !== session || this.sockets.get(s.conn) !== s) return
      for (const frame of await session.seal(text)) this.bridge?.send(s.conn, frame)
    }))
  }

  private async call(s: Socket, m: any) {
    const id = m?.id
    if (typeof id !== 'string' || !ID.test(id) || typeof m.verb !== 'string') return
    const a = m.verb === 'ping' ? { answer: {} } : m.verb === 'watch' ? this.watch(s, m.body) : READS.has(m.verb) ? await this.run(m.verb, m.body, s.id) : await this.once(s.id, id, m.verb, m.body)
    await this.say(s, { id, ...a })
  }

  /** Says something to a browser unasked. False when it isn't here. */
  push(id: string, push: string, data: unknown) {
    const s = [...this.sockets.values()].findLast(s => s.id === id && s.proven)
    if (s) void this.say(s, { push, data })
    return !!s
  }

  private run(verb: string, body: unknown, from = ''): Promise<Answered> {
    return this.o.answer(verb, body, from).then(
      answer => ({ answer: answer ?? {} }),
      e => ({ error: String(e?.message ?? e), status: Number(e?.status) || 400 }),
    )
  }

  /** A call that changes something runs once: asked again, by a browser that lost the answer or by the relay, it gets the first answer. */
  private once(browser: string, id: string, verb: string, body: unknown): Promise<Answered> {
    const key = `${browser} ${id}`
    const first = this.running.get(key)
    if (first) return first
    const { store } = this.o
    try {
      const had = store.answer(browser, id)
      if (had) return Promise.resolve(had.data ? JSON.parse(had.data) : { error: 'yap stopped while it was doing this, so it may be half done: look before you ask again', status: 409 })
      try {
        this.o.admit?.(verb, browser)
      } catch (e: any) {
        return Promise.resolve({ error: String(e?.message ?? e), status: Number(e?.status) || 400 })
      }
      // Written down before it runs: what can't be remembered is not begun.
      store.dropAnswers(this.now() - KEEP)
      store.saveAnswer(browser, id, this.now(), null)
    } catch (e: any) {
      return Promise.resolve({ error: `yap could not write this down, so it did not do it: ${e?.message ?? e}`, status: 500 })
    }
    const running = this.run(verb, body, browser)
      .then(a => {
        try {
          store.saveAnswer(browser, id, this.now(), JSON.stringify(a))
        } catch (e) {
          console.error('an answer could not be kept:', e)
        }
        return a
      })
      .finally(() => this.running.delete(key))
    this.running.set(key, running)
    return running
  }

  // What browsers watch.

  private watch(s: Socket, body: any): Answered {
    const one = (w: any) => (w && typeof w.id === 'string' ? { id: w.id as string, after: Number(w.after) || 0 } : undefined)
    if (body && 'state' in body) (s.watch.state = body.state ? true : undefined), (s.last.state = undefined)
    if (body && 'thread' in body) (s.watch.thread = one(body.thread)), (s.last.thread = undefined)
    if (body && 'log' in body) s.watch.log = one(body.log)
    void this.look()
    if (!this.ticking) {
      this.ticking = true
      this.later(() => this.tick(), 1000)
    }
    return { answer: {} }
  }

  private watching() {
    return [...this.sockets.values()].filter(s => s.proven && (s.watch.state || s.watch.thread || s.watch.log))
  }

  /**
   * Once a second while anybody watches: look, and say what is new. Sessions change in a dozen ways and not all of them
   * say so, and looking costs a millisecond.
   */
  private async tick() {
    if (!this.watching().length) return void (this.ticking = false)
    await this.look()
    this.later(() => this.tick(), 1000)
  }

  /** A thread said it changed: its watchers hear within 200 ms, however fast it goes on changing. */
  private changed(thread: string) {
    if (this.soon.has(thread) || !this.watching().some(s => s.watch.thread?.id === thread || s.watch.log?.id === thread)) return
    this.soon.add(thread)
    this.later(() => (this.soon.delete(thread), void this.look(thread)), 200)
  }

  private async look(thread?: string) {
    const all = this.watching()
    if (!thread && all.some(s => s.watch.state)) {
      const [sessions, chats] = await Promise.all([this.run('sessions', {}), this.run('chats', {})])
      const data = { sessions: 'answer' in sessions ? sessions.answer : [], chats: 'answer' in chats ? chats.answer : [] }
      const now = JSON.stringify(data)
      for (const s of all)
        if (s.watch.state && s.last.state !== now) {
          s.last.state = now
          void this.say(s, { push: 'state', data })
        }
    }
    await Promise.all(
      all.map(async s => {
        const { thread: t, log: l } = s.watch
        if (t && (!thread || t.id === thread)) {
          const from = t.after
          const a = await this.run('chat.read', { thread: t.id, after: from })
          // Another look, or another watch, was quicker.
          if ('answer' in a && s.watch.thread === t && t.after === from) {
            const { events, ...card } = a.answer as { events: { n: number }[] }
            const now = JSON.stringify(card)
            if (events.length || s.last.thread !== now) {
              t.after = events.at(-1)?.n ?? from
              s.last.thread = now
              void this.say(s, { push: 'thread', data: a.answer })
            }
          }
        }
        if (l && (!thread || l.id === thread)) {
          const from = l.after
          const a = await this.run('chat.run.log', { thread: l.id, after: from })
          if ('answer' in a && s.watch.log === l && l.after === from) {
            const { lines } = a.answer as { lines: { n: number }[] }
            if (lines.length) {
              l.after = lines.at(-1)!.n
              void this.say(s, { push: 'log', data: { thread: l.id, lines } })
            }
          }
        }
      }),
    )
  }

  // What browsers left for later.

  private pull() {
    this.pullAgain = true
    this.pulling ??= (async () => {
      while (this.pullAgain) {
        this.pullAgain = false
        await this.take().catch(() => {
          // The relay is out of reach, or not itself: the next connection asks again, and so does this.
          this.later(() => this.pull(), 30_000)
        })
      }
    })().finally(() => (this.pulling = null))
  }

  private async take() {
    const p = this.paired
    if (!p) return
    const at = `${p.relay}/d/${p.device}/held`
    const headers = { authorization: `Bearer ${p.secret}` }
    const r = await this.ask(at, { headers })
    if (!r.ok) throw new Error(`the relay said ${r.status}`)
    for (const { id, browser } of (await r.json()) as { id: string; browser: string }[]) {
      if (this.paired !== p || typeof id !== 'string' || !ID.test(id)) return
      const one = `${at}/${id}?browser=${encodeURIComponent(browser)}`
      const got = await this.ask(one, { headers })
      // Cancelled since.
      if (got.status === 404) continue
      if (!got.ok) throw new Error(`the relay said ${got.status}`)
      await this.start(browser, id, new Uint8Array(await got.arrayBuffer()))
      await this.ask(one, { method: 'DELETE', headers })
    }
  }

  /** A held start: only what a browser here sealed, only while it is good, and only once. */
  private async start(browser: string, id: string, blob: Uint8Array<ArrayBuffer>) {
    const b = this.who(browser)
    // Removed while the relay was out of reach, and still leaving starts there.
    if (!b) return /^[0-9a-f]{16}$/.test(browser) ? this.bridge?.tell({ k: 'revoke', id: browser }) : undefined
    const held = await unhold(unb64(b.key), who(this.paired!.device, browser), id, blob).catch(() => null)
    if (!held) {
      if (!this.said) console.error('a start left for later could not be opened, and was not run')
      this.said = true
      return
    }
    // One good for longer than its answer is kept could be run again after that.
    if (!(held.until > this.now() && held.until <= this.now() + KEEP)) return
    await this.once(browser, id, 'chat', held.body)
  }
}

const trim = (relay: string) => relay.trim().replace(/\/+$/, '')

/** One app this computer is connected to, as the window and the command line show it. */
export interface Connection {
  relay: string
  /** As a person knows it: `Rinai`, or the relay's host. */
  name: string
  /** The app's page, when it has one. */
  page: string | null
  connected: boolean
  browsers: ReturnType<Links['list']>
}

/**
 * Every relay this computer is connected to, each with a `Links` of its own: whoever owns one can say nothing about
 * another's browsers, and trouble at one is no trouble at the rest. ~/.yap/bridge.json holds them as `{ relays }`; one
 * pairing by itself, as yap kept it before, is read as the only one.
 */
export class Relays {
  /** `making`: offers under way, which keep a relay here before it is paired. */
  private all: { relay: string; kept: string | null; making: number; links: Links }[] = []
  /** The question on the desktop is open. */
  private asking = false

  constructor(private o: ConstructorParameters<typeof Links>[0]) {
    let had: { relay?: unknown }[] = []
    try {
      const saved = JSON.parse(o.file.load() ?? 'null')
      had = Array.isArray(saved?.relays) ? saved.relays : saved ? [saved] : []
    } catch (e) {
      console.error('the pairings could not be read:', e)
    }
    for (const p of had) if (typeof p?.relay === 'string') this.add(p.relay, JSON.stringify(p))
  }

  private add(relay: string, kept: string | null) {
    const one = { relay, kept, making: 0 } as (typeof this.all)[number]
    this.all.push(one)
    one.links = new Links({
      ...this.o,
      taken: id => this.all.some(r => r !== one && r.links.knows(id)),
      file: { load: () => one.kept, save: text => ((one.kept = text), this.save()) },
      vouch: async q => {
        if (this.asking) throw oops(409, 'yap is asking about a browser on your screen already: answer that first')
        this.asking = true
        try {
          await this.o.vouch(q)
        } finally {
          this.asking = false
        }
      },
    })
    return one
  }

  private save() {
    const kept = this.all.flatMap(r => r.kept ?? [])
    this.o.file.save(kept.length ? `{"relays":[${kept.join(',')}]}` : null)
  }

  private paired = () => this.all.filter(r => r.kept)

  private find(relay: string) {
    const one = this.paired().find(r => r.relay === trim(relay))
    if (!one) throw oops(404, `this computer is not connected to ${relay}`)
    return one
  }

  list(): Connection[] {
    return this.paired().map(({ relay, links }) => {
      const { page, connected } = links.status()
      return { relay, name: named(relay), page, connected, browsers: links.list() }
    })
  }

  /** A link for one more browser, through `relay`: the only one there is, or Rinai's, when none is named. It ends the link that was out. */
  async offer(relay?: string, page?: string) {
    const here = this.paired()
    const at = trim(relay || (here.length === 1 ? here[0].relay : RINAI))
    const one = this.all.find(r => r.relay === at) ?? this.add(at, null)
    one.making++
    try {
      const offer = await one.links.offer(at, page)
      for (const r of this.all) if (r !== one) r.links.withdraw()
      return { ...offer, relay: at, name: named(at) }
    } finally {
      // It came to nothing: no trace of it stays.
      if (!--one.making && !one.kept) this.all = this.all.filter(r => r !== one)
    }
  }

  withdraw() {
    for (const r of this.all) r.links.withdraw()
  }

  /** Out at every relay that calls a browser that: the ids are the relays' own, so two may share one. */
  remove(id: string) {
    const theirs = this.paired().filter(r => r.links.list().some(b => b.id === id))
    if (!theirs.length) throw oops(404, 'no such browser')
    for (const r of theirs) r.links.remove(id)
  }

  push(id: string, push: string, data: unknown) {
    return this.all.some(r => r.links.push(id, push, data))
  }

  /** Leaves one relay, or all of them. False when one could not be told. */
  async unpair(relay?: string) {
    const gone = relay ? [this.find(relay)] : this.paired()
    if (!gone.length) throw new Error('this computer is not paired')
    const told = await Promise.all(gone.map(r => r.links.unpair()))
    // One that was paired anew while the relay was told stays.
    this.all = this.all.filter(r => !gone.includes(r) || r.kept || r.making)
    return told.every(Boolean)
  }

  stop() {
    for (const r of this.all) r.links.stop()
  }
}
type Answered = { answer: unknown } | { error: string; status: number }
