import type { Chats } from './chat'
import type { Project } from './ports'
import { PROTOCOL, type Sessions, norm } from './sessions'

/** What `yap pair` got from the relay. */
export interface Pairing {
  relay: string
  device: string
  secret: string
}

/**
 * A pairing code from the relay. A machine it already knows asks for one more, so a second browser never cuts off the
 * first; one it doesn't (another relay, unpaired there, or a relay from before /code) becomes a new machine.
 */
export async function pair(relay: string, had: Pairing | null, ask: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<Pairing & { code: string; app?: string }> {
  if (had?.relay === relay) {
    const r = await ask(`${relay}/code`, { method: 'POST', headers: { authorization: `Bearer ${had.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ device: had.device }) })
    if (r.ok) return { ...had, ...((await r.json()) as { code: string; app?: string }) }
    // Anything but "I don't know you" is trouble: a new machine now would drop every browser there is.
    if (r.status !== 401 && r.status !== 404) throw new Error(`the relay said ${r.status}`)
  }
  const r = await ask(`${relay}/pair`, { method: 'POST' })
  if (!r.ok) throw new Error(`the relay said ${r.status}`)
  return { relay, ...((await r.json()) as { device: string; secret: string; code: string; app?: string }) }
}

/** The socket to the relay. Bun's WebSocket at the edge; a fake in the check. */
export interface Line {
  send(text: string): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: (() => void) | null
}
export type Dial = (url: string, secret: string) => Line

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
  const verbs: Record<string, (b: any) => unknown> = {
    hello: () => ({ ...PROTOCOL, verbs: Object.keys(verbs), extensions: ['board', 'spawn', 'doing', 'inbox', ...(chats ? ['chat', 'board-chat', 'task-chat'] : [])] }),
    projects: () => projects().map(p => ({ name: p.name, base: p.base, board: p.tracker ?? null })),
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
  // Chat: a Claude Code session the web talks to, read-only in the project, or with edits in a worktree of its own.
  if (chats) {
    verbs.chat = b =>
      chats.say(project(b.project), text(b), typeof b.thread === 'string' ? b.thread : undefined, b.board === true ? 'board' : b.edits === true ? 'edits' : 'read', b.task ?? null)
    // A thread is reached through its project: once the user removes the project, its threads are gone from the web.
    const mine = (b: any) => (project(chats.projectOf(String(b.thread))), String(b.thread))
    verbs['chat.read'] = b => chats.read(mine(b), Number(b.after) || 0)
    verbs['chat.diff'] = b => chats.diff(mine(b))
    verbs['chat.pr'] = b => chats.pr(mine(b), project(chats.projectOf(String(b.thread))), String(b.title ?? ''), String(b.body ?? ''))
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

/** How often the line says `ping`; the relay's QUIET is two and a half of these. */
export const BEAT = 20_000

/**
 * Holds the line to the relay open and answers what comes down it. Reconnects on its own, backing off to 15 s, so a
 * relay deploy or a sleeping laptop costs nothing but the calls made while it was away. A socket that died in its
 * sleep never says so: it is given up when the relay has been silent for two heartbeats.
 */
export class Bridge {
  private line: Line | null = null
  private wait = 1000
  private stopped = false
  private heard = 0
  /** The relay answers pings. One from before heartbeats doesn't, and its silence means nothing. */
  private beats = false
  connected = false

  constructor(
    readonly pairing: Pairing,
    private answer: (verb: string, body: unknown) => Promise<unknown>,
    private open: Dial = dial,
    private later: (fn: () => void, ms: number) => void = (fn, ms) => void setTimeout(fn, ms),
    private now: () => number = Date.now,
  ) {
    this.connect()
    this.beat()
  }

  private beat() {
    if (this.stopped) return
    const silent = this.now() - this.heard
    if (this.connected ? this.beats && silent > 2 * BEAT : this.line && silent > 2 * BEAT) this.drop(this.line!, 0)
    else if (this.connected) this.line!.send('ping')
    this.later(() => this.beat(), BEAT)
  }

  /** Done with this socket, whether or not it ever says it closed. */
  private drop(line: Line, wait: number) {
    if (this.line !== line || this.stopped) return
    this.line = null
    this.connected = false
    line.close()
    this.later(() => this.connect(), wait)
  }

  private connect() {
    if (this.stopped) return
    const url = `${this.pairing.relay.replace(/^http/, 'ws').replace(/\/$/, '')}/connect?device=${this.pairing.device}`
    const line = (this.line = this.open(url, this.pairing.secret))
    this.heard = this.now()
    line.onopen = () => {
      if (this.line !== line) return line.close()
      this.connected = true
      this.wait = 1000
      this.heard = this.now()
      line.send('ping')
    }
    line.onclose = () => {
      if (this.line !== line) return
      this.connected = false
      this.drop(line, this.wait)
      this.wait = Math.min(this.wait * 2, 15_000)
    }
    line.onmessage = async e => {
      if (this.line === line) this.heard = this.now()
      if (e.data === 'pong') return void (this.beats = true)
      let m: { id?: string; verb?: string; body?: unknown }
      try {
        m = JSON.parse(String(e.data))
      } catch {
        return
      }
      if (!m.id || !m.verb) return
      try {
        line.send(JSON.stringify({ id: m.id, answer: (await this.answer(m.verb, m.body)) ?? {} }))
      } catch (err: any) {
        line.send(JSON.stringify({ id: m.id, error: String(err?.message ?? err), status: err?.status }))
      }
    }
  }

  stop() {
    this.stopped = true
    this.line?.close()
  }
}
