import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, dirname, join, normalize, sep } from 'node:path'
import { type ChatEvent, type Chats, rooted, short } from './chat'
import type { Project } from './ports'
import { type Sessions, norm } from './sessions'
import { spawn, which } from './start'

/** The browsers connected to this computer. Y1's `Links` in `src/bridge.ts` is one; a fake in the check. */
export interface Browsers {
  list(): { id: string; name: string; at: number; seen: number; on: boolean }[]
  remove(id: string): unknown
  offer(): Promise<{ link: string | null; code: string; until: number }>
  status(): { relay: string | null; connected: boolean; name?: string }
}

/** `stopped`: a person did that, so it is no failure and no news. */
export type AgentState = 'waiting' | 'working' | 'idle' | 'failed' | 'done' | 'stopped'

/** One agent on this computer, as the window and the tray show it. */
export interface Agent {
  id: string
  /** `chat`: started from Rinai. `spawn`: started in the background by another. `session`: open in the person's own terminal. */
  kind: 'chat' | 'session' | 'spawn'
  name: string
  project: string
  state: AgentState
  /** One line on what it is at, or its last word. */
  doing: string
  task: number | null
  /** When it got into this state, so a list sorted by it holds still while an agent works. */
  at: number
  asks: { id: string; text: string }[]
}

export interface Detail extends Agent {
  branch: string | null
  pr: { number: number; url: string } | null
  model: string
  /** A message waiting for the turn to end. */
  queued: string | null
  /** The app it runs in its branch, when it does. */
  run: { state: string; url: string | null } | null
  /** Files it changed, for a session in a terminal, whose words yap never sees. */
  files: string[]
  /** What the window may do with it now. */
  can: { say: boolean; stop: boolean; folder: boolean }
  events: ChatEvent[]
}

// ---- Signing the page in

const TICKET = 60_000
const STAY = 30 * 24 * 60 * 60_000

/**
 * How a browser window gets to call this yap. Whoever holds the token asks for a ticket, good once and for a minute,
 * and the page that hands it in gets a key. It is no cookie: a browser sends those to every port of a host, and any
 * program may answer on another. The page keeps the key where only this port's pages can read it and signs each call
 * with it, so it goes nowhere, not even to a program that took yap's port. The key is made from the token and nothing
 * is kept, so a window left open works again after yap restarts, and a new token signs everyone out.
 */
export class Doors {
  private tickets = new Map<string, { until: number; to?: string }>()

  constructor(private token: string, private now: () => number = Date.now) {}

  private key = (body: string) => mac(this.token, `page ${body}`, 'base64url')

  /** For the window, or with `to` for a link that nobody should read off a command line. */
  ticket(to?: string) {
    for (const [t, { until }] of this.tickets) if (until <= this.now()) this.tickets.delete(t)
    const t = randomBytes(24).toString('base64url')
    this.tickets.set(t, { until: this.now() + TICKET, to })
    return t
  }

  private take(ticket: string) {
    const t = this.tickets.get(ticket)
    this.tickets.delete(ticket)
    return t && t.until > this.now() ? t : null
  }

  /** `<until>.<random>.<key>` for a window's ticket that is still good, which it no longer is after; null for any other. */
  enter(ticket: string) {
    const t = this.take(ticket)
    if (!t || t.to) return null
    const body = `${this.now() + STAY}.${randomBytes(9).toString('base64url')}`
    return `${body}.${this.key(body)}`
  }

  /** The link behind a ticket. */
  link(ticket: string) {
    return this.take(ticket)?.to ?? null
  }

  /**
   * Whether the page made this request: `<until>.<random>.<when>.<HMAC(key, "<when> <method> <path>")>`, in a header or,
   * where a page can set none, in the address. Good for a minute.
   */
  knows(req: Request) {
    const url = new URL(req.url)
    const [until, id, at, given, more] = (req.headers.get('x-yap-page') ?? url.searchParams.get('page') ?? '').split('.')
    if (!given || more !== undefined || !(Number(until) > this.now()) || !(Math.abs(this.now() - Number(at)) < TICKET)) return false
    const [a, b] = [Buffer.from(given), Buffer.from(mac(this.key(`${until}.${id}`), `${at} ${req.method} ${url.pathname}`, 'base64url'))]
    return a.length === b.length && timingSafeEqual(a, b)
  }
}

const mac = (key: string, text: string, as: 'hex' | 'base64url') => createHmac('sha256', key).update(text).digest(as)

/** What yap answers to a random `nonce`, so whoever is about to send the token knows it is yap that gets it. */
export const proof = (token: string, port: number, nonce: string) => mac(token, `yap ${port} ${nonce}`, 'hex')

/** Whether /proc/net/tcp and tcp6 say the connection from `peer` to `port` is another person's. Root's is a proxy's. */
export const others = (tables: string, peer: number, port: number, me: number) => {
  const hex = (n: number) => `:${n.toString(16).toUpperCase().padStart(4, '0')}`
  return tables.split('\n').map(l => l.trim().split(/\s+/)).some(f => f[1]?.endsWith(hex(peer)) && f[2]?.endsWith(hex(port)) && ![0, me].includes(Number(f[7])))
}

/**
 * Whether the browser on the other end is this person's. On Linux and Mac everyone on the computer can read what a
 * program was started with, a browser's link included, and could be quicker with it. Windows shows that to nobody else.
 */
export async function ours(peer: number, port: number) {
  if (process.platform === 'win32') return true
  const me = process.getuid!()
  // No line at all is a browser outside, let in by whoever runs this machine: a container, WSL.
  if (process.platform === 'linux') return !others(['tcp', 'tcp6'].map(t => (existsSync(`/proc/net/${t}`) ? readFileSync(`/proc/net/${t}`, 'utf8') : '')).join('\n'), peer, port, me)
  // Lists this person's own connections and nobody else's.
  const p = spawn(['/usr/sbin/lsof', '-nP', '-a', '-u', String(me), `-iTCP:${peer}`, '-Fn'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' })
  return new RegExp(`^n\\S+:${peer}->\\S+:${port}$`, 'm').test(await new Response(p.stdout).text())
}

// ---- Who is here

/** A finished agent stays in the list this long. */
const KEPT = 24 * 60 * 60_000
/** A session says when a turn starts, not when the person cuts it off: quiet this long, it isn't working. */
const QUIET = 10 * 60_000

const RANK: Record<AgentState, number> = { waiting: 0, failed: 1, working: 2, idle: 3, done: 4, stopped: 4 }

/** Waiting on you first, the longest wait on top; then the rest by state, newest first. */
export const byNeed = (a: Agent, b: Agent) =>
  RANK[a.state] - RANK[b.state] || (a.state === 'waiting' ? a.at - b.at : b.at - a.at) || (a.id < b.id ? -1 : 1)

const line = (s: string, max = 160) => short(s, max)
const STOPPED = 'Stopped'

const WINDOW = 'the yap window'

export class Desk {
  constructor(
    private sessions: Pick<Sessions, 'list' | 'spawns' | 'spawnsIn' | 'inbox' | 'say' | 'stopSpawn'>,
    private chats: Chats,
    private projects: () => Project[],
    private show: (path: string) => void = reveal,
    private now: () => number = Date.now,
  ) {}

  private project = (path: string) => this.projects().find(p => norm(p.path) === norm(path))?.name ?? basename(path)

  agents(): Agent[] {
    const now = this.now()
    const live = this.sessions.list()
    const asked = new Map(this.sessions.inbox().map(m => [m.id, m.at]))
    const asks = (s?: (typeof live)[number]) => (s?.unanswered ?? []).filter(q => q.to.includes('the user')).map(({ id, text }) => ({ id, text }))
    const since = (qs: { id: string }[], or: number) => Math.min(...qs.map(q => asked.get(q.id) ?? or))

    const spawns = this.sessions.spawns().filter(sp => !sp.done || now - sp.done < KEPT)
    const theirs = new Map(live.map(s => [s.id.slice(0, 8), s]))
    const out: Agent[] = spawns.map(sp => {
      const s = theirs.get(sp.id)
      theirs.delete(sp.id)
      const open = sp.done ? [] : asks(s)
      const last = sp.stopped ? STOPPED : sp.done ? sp.result : s?.doing || this.sessions.spawns(sp.id)[0]?.log?.findLast(l => !l.you)?.line
      return {
        id: sp.id, kind: 'spawn', name: line(sp.task, 120), project: this.project(s?.repo ?? sp.cwd),
        state: open.length ? 'waiting' : !sp.done ? 'working' : sp.stopped ? 'stopped' : sp.ok ? 'done' : 'failed',
        doing: line(rooted(last ?? '', sp.cwd)), task: null, at: open.length ? since(open, now) : (sp.done ?? sp.started), asks: open,
      }
    })
    for (const s of theirs.values()) {
      const open = asks(s)
      const working = !!s.busy && now - s.at < QUIET
      out.push({
        id: s.id, kind: 'session', name: s.name || `Session ${s.id.slice(0, 8)}`, project: this.project(s.repo),
        state: open.length ? 'waiting' : working ? 'working' : 'idle',
        doing: line(s.doing || (s.files.length ? `Changed ${s.files.at(-1)}` : '')), task: null,
        at: open.length ? since(open, now) : working ? s.started : s.at, asks: open,
      })
    }
    const known = new Set(this.projects().map(p => p.name))
    for (const c of this.chats.list()) {
      if (!known.has(c.project) || (!c.busy && now - c.at > KEPT)) continue
      const events = this.chats.read(c.thread).events
      const end = events.at(-1)
      const stopped = !c.busy && end?.kind === 'error' && end.text === 'stopped'
      const said = events.findLast(e => e.kind === 'text' || (e.kind === 'error' && e.text !== 'stopped') || (c.busy && e.kind === 'tool'))
      out.push({
        id: c.thread, kind: 'chat', name: line(c.title, 120) || 'New chat', project: c.project,
        state: c.busy ? 'working' : stopped ? 'stopped' : end?.kind === 'error' ? 'failed' : c.pr ? 'done' : 'idle',
        doing: stopped ? STOPPED : line(said?.text ?? ''), task: c.task, at: c.busy ? (events.findLast(e => e.kind === 'you')?.at ?? c.at) : c.at, asks: [],
      })
    }
    return out.sort(byNeed)
  }

  private find(kind: string, id: string) {
    const a = this.agents().find(a => a.kind === kind && a.id === id)
    if (!a) throw Object.assign(new Error('That agent is gone.'), { status: 404 })
    return a
  }

  /** One agent, with what it said after event `after`. */
  read(kind: string, id: string, after = 0): Detail {
    const a = this.find(kind, id)
    const none = { branch: null, pr: null, model: '', queued: null, run: null, files: [] as string[], events: [] as ChatEvent[] }
    if (kind === 'chat') {
      const c = this.chats.read(id, after) as ReturnType<Chats['read']> & Partial<Pick<Detail, 'model' | 'queued' | 'run'>>
      return { ...a, ...none, branch: c.branch, pr: c.pr, model: c.model ?? '', queued: c.queued ?? null, run: c.run ?? null, events: c.events, can: { say: true, stop: c.busy, folder: true } }
    }
    if (kind === 'session') {
      const s = this.sessions.list().find(s => s.id === id)!
      return { ...a, ...none, files: s.files.slice(-200).reverse(), can: { say: true, stop: false, folder: true } }
    }
    // A background agent works to its end: its task is the first event, its last word the last.
    const sp = this.sessions.spawns(id)[0]!
    const events: ChatEvent[] = [
      { n: 1, at: sp.started, kind: 'you', text: sp.task },
      ...(sp.log ?? []).map(l => ({ n: l.n + 1, at: l.at, ...(l.you ? { kind: 'you' as const, text: l.line } : { kind: 'tool' as const, text: rooted(l.line, sp.cwd) }) })),
    ]
    // Ends as a chat does that was stopped.
    if (sp.stopped) events.push({ n: sp.steps + 2, at: sp.done!, kind: 'error', text: 'stopped' })
    else if (sp.done) events.push({ n: sp.steps + 2, at: sp.done, kind: sp.ok ? 'text' : 'error', text: sp.result ?? '' }, { n: sp.steps + 3, at: sp.done, kind: 'done', text: '' })
    return { ...a, ...none, events: events.filter(e => e.n > after), can: { say: !sp.done, stop: !sp.done, folder: true } }
  }

  /**
   * What the person typed to an agent: a turn for a chat, a message for one that runs elsewhere, an answer with `re`.
   * Each is told it came through yap's window and not more: an agent can read the token that opens one.
   */
  async say(kind: string, id: string, text: string, re?: string) {
    this.find(kind, id)
    if (kind === 'chat') {
      const p = this.projects().find(p => p.name === this.chats.projectOf(id))
      if (!p) throw new Error('That project is no longer in yap.')
      return this.chats.say(p, text, id, undefined, undefined, { via: WINDOW })
    }
    const s = this.sessions.list().find(s => s.id === id || (kind === 'spawn' && s.id.startsWith(id)))
    if (!s) throw Object.assign(new Error("It can't hear you yet. Try again in a moment."), { status: 409 })
    await this.sessions.say({ cwd: s.top, text, to: s.id, re, via: WINDOW })
  }

  /**
   * An agent of the person's own in a project: a chat with edits in its own copy, as Rinai starts one without a task.
   * With no agent named it is the first of those installed.
   */
  async start(m: { project?: unknown; text?: unknown; agent?: unknown; model?: unknown; effort?: unknown; plan?: unknown }) {
    const p = this.projects().find(p => p.name === m.project)
    if (!p) throw new Error('That project is no longer in yap.')
    const text = String(m.text ?? '').trim()
    if (!text) throw new Error('Say what the agent should do.')
    const word = (v: unknown) => (v == null || v === '' ? undefined : String(v))
    const agent = word(m.agent) ?? (await this.chats.agents())[0]?.id
    if (!agent) throw new Error('There is no agent on this computer yet. Install Claude Code or Codex first.')
    const { thread } = await this.chats.say(p, text, undefined, 'edits', null, { agent, model: word(m.model), effort: word(m.effort), plan: m.plan === true, via: WINDOW })
    return { kind: 'chat' as const, id: thread }
  }

  /** Stops an agent. A message that waited for a chat's turn to end comes back with it: sent later, by itself, it would surprise. */
  stop(kind: string, id: string) {
    this.find(kind, id)
    if (kind === 'chat') {
      const back = this.unqueue(kind, id)
      this.chats.stop(id)
      return back
    }
    if (kind !== 'spawn') throw new Error('It runs in your own terminal: stop it there.')
    this.sessions.stopSpawn(id)
  }

  /** Takes back the message that waits for a chat's turn to end, if one does. `images` are their names. */
  unqueue(kind: string, id: string): { queued: string | null; images: string[] } {
    this.find(kind, id)
    if (kind !== 'chat') throw new Error('Nothing waits here: it gets what you write at once.')
    if (this.chats.read(id, Infinity).queued === null) return { queued: null, images: [] }
    const { text, images } = this.chats.unqueue(id)
    return { queued: text, images }
  }

  /** The agents of yap's own that work in a project now; not the sessions in somebody's terminal. */
  private async at(p: Project) {
    return { chats: this.chats.list(p.name).filter(c => c.busy).length, spawns: (await this.sessions.spawnsIn(p.path)).filter(sp => !sp.done) }
  }

  async working(p: Project) {
    const { chats, spawns } = await this.at(p)
    return chats + spawns.length
  }

  /** Stops all that yap runs in a project that was removed, and says how many agents that were. */
  async halt(p: Project) {
    const { chats, spawns } = await this.at(p)
    for (const sp of spawns) this.sessions.stopSpawn(sp.id, 'Stopped: its project was removed from yap.')
    await this.chats.halt(p.name)
    return chats + spawns.length
  }

  folder(kind: string, id: string) {
    this.find(kind, id)
    const at = kind === 'chat' ? this.chats.folder(id) : kind === 'spawn' ? this.sessions.spawns(id)[0]!.cwd : this.sessions.list().find(s => s.id === id)!.top
    if (!existsSync(at)) throw new Error("Its folder isn't there any more.")
    this.show(at)
  }

  openProject(id: number) {
    const p = this.projects().find(p => p.id === id)
    if (!p || !existsSync(p.path)) throw new Error("That folder isn't there any more.")
    this.show(p.path)
  }
}

export const computer = () => hostname()

// ---- This computer's screen

const start = (cmd: string[]) => spawn(cmd, { stdio: ['ignore', 'ignore', 'ignore'], detached: true } as any).unref()

/** A folder in Explorer, Finder or whatever there is. */
export function reveal(path: string) {
  start([process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', process.platform === 'win32' ? path.replace(/\//g, '\\') : path])
}

/** A link in the browser this person uses. */
export function browse(link: string) {
  if (!/^https?:\/\/[^\s"]+$/.test(link)) throw new Error('not a link')
  start(process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', link] : [process.platform === 'darwin' ? 'open' : 'xdg-open', link])
}

/** Edge or Chrome on this computer, which can open a page as a window of its own. */
export function appBrowser(there: (p: string) => boolean = existsSync, env: Record<string, string | undefined> = process.env, platform: string = process.platform) {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => !!r)
    return ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe'].flatMap(exe => roots.map(r => `${r}\\${exe}`)).find(there) ?? null
  }
  if (platform === 'darwin') return ['Google Chrome', 'Microsoft Edge'].map(n => `/Applications/${n}.app/Contents/MacOS/${n}`).find(there) ?? null
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].map(n => which(n)).find(Boolean) ?? null
}

/**
 * The window. It has a browser profile of its own, so it opens at its own size, remembers where it was put, and
 * stays out of the person's tabs and history.
 */
export function openWindow(link: string, home: string, exe = appBrowser()) {
  if (!exe) return void browse(link)
  const profile = join(home, 'window')
  start([exe, `--app=${link}`, `--user-data-dir=${profile}`, ...(existsSync(profile) ? [] : ['--window-size=1080,760']), '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions'])
}

// The folder picker everyone knows, on top: a window from the background opens behind the others without an owner that is.
const PICK = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class Dlg {}
[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IItem {
  void a(); void b(); void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name); }
[ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDlg {
  [PreserveSig] int Show(IntPtr owner); void a(); void b(); void c(); void d(); void e(); void SetOptions(uint o); void GetOptions(out uint o);
  void f(); void g(); void h(); void i(); void j(); void k(); void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t); void l(); void m(); void GetResult(out IItem item); }
public static class Pick { public static string Run(IntPtr owner, bool show) {
  var d = (IDlg)new Dlg(); uint o; d.GetOptions(out o); d.SetOptions(o | 0x20 | 0x40); d.SetTitle("Choose a project folder");
  if (!show || d.Show(owner) != 0) return ""; IItem i; d.GetResult(out i); string p; i.GetDisplayName(0x80058000, out p); return p; } }
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if ($env:YAP_DRY) { [Pick]::Run([IntPtr]::Zero, $false); 'ready'; exit }
$f = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; FormBorderStyle = 'None'; Opacity = 0; Width = 1; Height = 1; StartPosition = 'CenterScreen' }
$f.Show(); $f.Activate()
[Pick]::Run($f.Handle, $true)
$f.Close()`

let picking: Promise<string | null> | undefined
/** The folder a person picks on this computer's screen, or null when they close the box. One box at a time. */
export function pickFolder(dry = false) {
  return (picking ??= (async () => {
    const cmd =
      process.platform === 'win32'
        ? ['powershell', '-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PICK, 'utf16le').toString('base64')]
        : process.platform === 'darwin'
          ? ['osascript', '-e', 'POSIX path of (choose folder with prompt "Choose a project folder")']
          : ['zenity', '--file-selection', '--directory', '--title=Choose a project folder']
    try {
      const p = spawn(cmd, { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore', windowsHide: true, env: { ...process.env, ...(dry ? { YAP_DRY: '1' } : {}) } })
      return (await new Response(p.stdout).text()).trim() || null
    } catch {
      throw new Error("There is no folder box on this computer. Type the folder's path.")
    }
  })().finally(() => (picking = undefined)))
}

// ---- The page

const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', ico: 'image/x-icon', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8' }
const APP = join(import.meta.dir, 'app')
const ASSETS = join(import.meta.dir, '..', 'assets')

/** A file of the page. Nothing in it is secret: what is, it asks the API for. */
export async function page(path: string) {
  const name = path.replace(/^\/app\/?/, '') || 'index.html'
  const from = /^yap\.(svg|ico)$/.test(name) ? ASSETS : APP
  const at = normalize(join(from, name))
  const type = TYPES[name.split('.').pop() ?? '']
  const file = Bun.file(at)
  if (!type || !at.startsWith(from + sep) || !(await file.exists())) return new Response('not found', { status: 404 })
  return new Response(file, {
    headers: {
      'content-type': type,
      'cache-control': type === TYPES.woff2 ? 'max-age=86400' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  })
}
