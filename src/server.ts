import { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { Agents, ClaudeCli, CodexCli, remembered } from './agent'
import { Crew } from './crew'
import { build, dir, home, port, setSettings, settings, url, version } from './env'
import { claudeMemories } from './memory'
import { Rinai } from './rinai'
import { PROTOCOL, Sessions } from './sessions'
import { ALL, events, local } from './wire'
import { SqliteStore } from './store'
import { Relays, remote } from './bridge'
import { Chats } from './chat'
import { Dialog } from './dialog'
import { Friends } from './friends'
import { Idle } from './idle'
import { BoardWatch } from './watch'
import { AnyPanes, Herdr, HerdrCore } from './herdr'
import { own, spawn } from './start'
import { login } from './startup'
import { loginCommand, trayOn } from './tray'
import { Desk, Doors, browse, computer, ours, page, pickFolder, proof, reveal } from './window'
import { LocalWorkspace } from './workspace'

// Nobody else's: what agents and people said is in there, not only the keys. Windows keeps it so by where it is.
mkdirSync(home, { recursive: true, mode: 0o700 })
if (process.platform !== 'win32') chmodSync(home, 0o700)

// The port first: two yaps can start at once, and the one that comes second must not have touched the other's work.
// Whoever asks before this one is ready waits for it.
let open = () => {}
const opened = new Promise<void>(r => (open = r))
const server = (() => {
  try {
    return Bun.serve({
      hostname: '127.0.0.1',
      port,
      // A request can wait on the desktop dialog for two minutes.
      idleTimeout: 150,
      fetch: async req => {
        if (foreign(req)) return new Response('forbidden', { status: 403 })
        await opened
        return new URL(req.url).pathname.startsWith('/api/proof/') ? fetch(req.url) : Response.json({ error: 'yap was only just starting. Try again.' }, { status: 503 })
      },
    })
  } catch (e: any) {
    if (e?.code !== 'EADDRINUSE') throw e
    console.error(`another yap, or another program, is on ${url} already: this one ends`)
    process.exit(1)
  }
})()

const store = new SqliteStore(new Database(join(home, 'yap.db'), { create: true }))
const ws = new LocalWorkspace(undefined, { trees: [join(home, 'chats'), join(home, 'wt')], repos: () => store.projects().map(p => p.path) })

// Server-sent pings: a client refetches state when one lands.
const clients = new Set<ReadableStreamDefaultController>()
const ping = () => {
  for (const c of clients) {
    try {
      c.enqueue('data: x\n\n')
    } catch {
      clients.delete(c)
    }
  }
}
let pending: Timer | undefined
const changed = () => {
  pending ??= setTimeout(() => {
    pending = undefined
    ping()
  }, 150)
}
// Keeps idle streams from being timed out by the client's fetch.
setInterval(ping, 30_000)

// A goal a session handed over reports back to it when it lands or gets stuck (`sessions` is set by then).
const crew = new Crew(store, ws, new ClaudeCli(), new Rinai(), home, changed, (g, p, stuck) =>
  void sessions.goalReport({ session: g.asker!, cwd: p.path, goal: g.id, text: stuck ?? g.summary, ok: !stuck }).catch(() => {}),
)
await crew.recover()
// Tasks handed to the crew on the board. A pull, once a minute: nothing on the web can reach this machine.
const watch = () => void crew.watch().catch(() => {})
watch()
setInterval(watch, 60_000)
const idle = new Idle()
const panes = new AnyPanes([idle, new HerdrCore(), new Herdr()])
const sessions = new Sessions(ws, store, Date.now, { wake: async (s, text, person) => (person || settings().wake) && panes.wake(s, text) }, new Agents({ claude: new ClaudeCli(), codex: new CodexCli() }), () => settings().spawns)
sessions.memories = () => claudeMemories(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'))

// The browsers `yap pair` let in, and the one line out to the relay they come through.
/** Whole or not at all: it holds keys. */
const secretFile = (name: string) => {
  const at = join(home, name)
  return {
    load: () => (existsSync(at) ? readFileSync(at, 'utf8') : null),
    save: (text: string | null) => {
      if (text === null) return rmSync(at, { force: true })
      writeFileSync(`${at}.new`, text, { mode: 0o600 })
      renameSync(`${at}.new`, at)
    },
  }
}
const chats = new Chats(new Agents({ claude: new ClaudeCli(), codex: new CodexCli() }), ws, home, store, undefined, undefined, { agents: remembered(), tracker: new Rinai(), folder: reveal })
// Asked for now, so the first browser to say hello doesn't wait for it.
void chats.agents()
// Apps running in worktrees end with yap: Windows does it by itself, elsewhere the exit handler needs an exit.
if (process.platform !== 'win32') for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, () => process.exit(0))
const answerRemote = remote(sessions, () => store.projects(), chats)
const answerLocal = local(sessions)
const relays = new Relays({
  file: secretFile('bridge.json'),
  store,
  answer: answerRemote,
  vouch: q => vouch(q),
  name: computer(),
  on: fn => (chats as { on?: (fn: (thread: string) => void) => unknown }).on?.(fn),
  changed,
})

// Other people's yaps, on a pairing of their own: what a friend can reach is in src/friends.ts, and none of it is `remote`.
const friends = new Friends({
  sessions, store, changed, vouch: q => vouch(q),
  projects: () => store.projects(),
  first: path => ws.first(path),
  pairing: secretFile('friends-line.json'),
  file: secretFile('friends.json'),
  name: userInfo().username,
})

new BoardWatch({ sessions, projects: () => store.projects(), tracker: new Rinai() }).start()

// This server runs shell commands, so a web page must not be able to drive it:
// refuse anything not addressed to localhost or sent from another origin.
function foreign(req: Request) {
  const host = req.headers.get('host') ?? ''
  const origin = req.headers.get('origin')
  let from = host
  try {
    from = origin === null ? host : new URL(origin).host
  } catch {
    return true
  }
  return !/^(localhost|127\.0\.0\.1):\d+$/.test(host) || from !== host
}

// A raw local client can send any Host it likes, so the API also wants the token only this user can read.
// Hooks stay open: they only report, and must work from a bare curl.
const tokenFile = join(home, 'token')
if (!existsSync(tokenFile)) writeFileSync(tokenFile, randomBytes(24).toString('hex'), { mode: 0o600 })
const token = readFileSync(tokenFile, 'utf8').trim()
// For hooks/yap.sh, which has no way to work out a proof: a new question at each start, so one that was put to another
// program while yap was down is never the one asked again.
const riddle = randomBytes(32).toString('hex')
writeFileSync(join(home, 'hook'), `${riddle} ${proof(token, port, riddle)}\n`, { mode: 0o600 })
// The window signs in with a ticket the token bought, signs what it asks, and may call /api/*, which the hooks are not part of.
const doors = new Doors(token)
/** A link that carries a secret, as it may stand on a command line. */
const hop = (link: string) => `${url}/app/go?ticket=${doors.ticket(link)}`
const windowed = (req: Request) => /^\/api\/(?!hook\/)/.test(new URL(req.url).pathname) && doors.knows(req)
const denied = (req: Request) => foreign(req) || (req.headers.get('x-yap-token') !== token && !windowed(req))

const desk = new Desk(sessions, chats, () => store.projects())
// The window and the icon show what agents do as they do it, at most twice a second.
let soon: Timer | undefined
const stirred = () => void (soon ??= setTimeout(() => ((soon = undefined), ping()), 500))
sessions.listen(stirred)
;(chats as { on?: (fn: () => void) => void }).on?.(stirred)
const startedAt = Date.now()
let offered: { link: string | null; until: number } | undefined
// Asking Windows takes a process, and the window asks at every change.
let atLogin: { at: number; on: boolean } | undefined
const startsAtLogin = () => (atLogin && Date.now() - atLogin.at < 60_000 ? atLogin : (atLogin = { at: Date.now(), on: !!login()?.get() })).on

type Handler = (req: Request & { params: Record<string, string> }, body: any) => unknown

// `quiet`: called on every tool use, and nothing the board shows changes.
const api = (fn: Handler, quiet = false) => async (req: Request & { params: Record<string, string> }) => {
  if (denied(req)) return new Response('forbidden', { status: 403 })
  try {
    const body = req.method === 'GET' ? {} : await req.json().catch(() => ({}))
    const out = (await fn(req, body)) ?? { ok: true }
    if (req.method !== 'GET' && !quiet) changed()
    return Response.json(out)
  } catch (e: any) {
    // `code`: one of yap's own, for a page that says it in its own words. The system's are in capitals.
    return Response.json({ error: String(e?.message ?? e), ...(/^[a-z_]+$/.test(e?.code) ? { code: e.code } : {}) }, { status: e?.status ?? 400 })
  }
}

const EDITABLE = ['draft', 'todo', 'escalated']

// What would let work merge that nobody checked asks the person at the desktop: the API token is a file any crew
// agent can read, a dialog is not something it can answer. YAP_YOLO=1 trusts whoever holds the token.
const human = process.env.YAP_YOLO === '1' ? { confirm: async () => true } : new Dialog()
async function vouch(question: string) {
  if (!(await human.confirm(`${question}\n\nSay yes only if you asked for this just now. An agent on this computer can ask yap for it too, but only you can answer here.`)))
    throw Object.assign(new Error('There was no yes on your screen, so nothing changed.'), { code: 'declined' })
}

server.reload({
  routes: {
    '/api/state': api(() => ({
      build,
      dir,
      version,
      projects: store.projects(),
      goals: store.goals().map(g => ({ ...g, brief: undefined })),
      tickets: store.tickets(),
      activity: crew.activity(),
    })),

    '/api/events': api(req => {
      const q = new URL(req.url).searchParams
      const num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined)
      return store.events({ ticket_id: num('ticket'), project_id: num('project'), limit: num('limit') })
    }),

    '/api/stream': (req, server) => {
      if (denied(req)) return new Response('forbidden', { status: 403 })
      server.timeout(req, 0)
      let me: ReadableStreamDefaultController
      const body = new ReadableStream({
        start(c) {
          clients.add((me = c))
          c.enqueue('data: x\n\n')
        },
        cancel() {
          clients.delete(me)
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } })
    },

    // Agents die with the daemon; recover() puts their tickets back on the board at next start.
    '/api/stop': {
      POST: api(() => {
        setTimeout(() => process.exit(0), 50)
      }),
    },

    // Claude Code hooks from every session on this machine. Never fails: a hook must not break the session. The
    // token too: a hook's answer carries other sessions' prompts and messages, and a post can speak as any session.
    '/api/hook/:event': {
      POST: async req => {
        // Empty: hooks installed before the token carry no -f, and a body would land in their session as text.
        if (denied(req)) return new Response(null, { status: 403 })
        try {
          // A harness that hosts Claude Code (Kodr) sets YAP_SESSION to its own id for the conversation, which
          // outlives Claude's session id; the hooks pass it as ?session=.
          const input = await req.json()
          // ?ack=: the seq of the last answer the hook printed. Its answer's seq comes back as a header, so the
          // body stays what Claude Code reads.
          const q = new URL(req.url).searchParams
          const as = q.get('session')
          const ack = q.get('ack')
          const got: { seq?: number } = {}
          const out = await sessions.hook(req.params.event, { ...input, ...(as ? { session_id: as } : {}), codex: q.get('for') === 'codex', once: q.has('once'), terminal: q.get('terminal') || undefined }, ack && /^\d+$/.test(ack) ? Number(ack) : undefined, got)
          return Response.json(out, got.seq ? { headers: { 'x-yap-seq': String(got.seq) } } : undefined)
        } catch {
          return Response.json({})
        }
      },
    },
    // An idle Claude Code session's own ear (src/idle.ts): held until there is a message for it. 200: the line to wake
    // it with. 204: nothing yet, ask again. 410: stop asking.
    '/api/hook/wait': {
      POST: async (req, server) => {
        if (denied(req)) return new Response(null, { status: 403 })
        server.timeout(req, 0)
        const input: any = await req.json().catch(() => ({}))
        const pid = Number(new URL(req.url).searchParams.get('pid'))
        const over = new Response(null, { status: 410 })
        // With `wake` off it still listens: for the person, whose own words always wake it.
        if (!(await idle.stays(pid))) return over
        const m = sessions.mail(String(input.session_id ?? ''), pid, settings().wake)
        if ('over' in m) return over
        if (m.wake) idle.end(String(input.session_id))
        const got = m.wake ?? (await idle.hold(String(input.session_id), req.signal))
        return got === null ? over : got === undefined ? new Response(null, { status: 204 }) : new Response(got)
      },
    },
    // YAP (docs/yap.md): the same as the hooks, in plain verbs and answers, for any agent.
    '/yap': api(() => ({ ...PROTOCOL, verbs: ALL })),
    // What happens in a repo as it happens, for a harness: who joins, leaves and edits, notes, and messages to
    // wake its sessions for. `?cwd=` keeps it to the repo that directory sits in.
    '/yap/events': async (req, server) => {
      if (denied(req)) return new Response('forbidden', { status: 403 })
      server.timeout(req, 0)
      const body = await events(sessions, new URL(req.url).searchParams.get('cwd'))
      return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } })
    },
    '/yap/:verb': { POST: api((req, b) => answerLocal(req.params.verb, b), true) },
    '/api/sessions': api(() => sessions.list()),
    '/api/spawns': api(req => {
      const q = new URL(req.url).searchParams
      return sessions.spawns(q.get('id') || undefined, Number(q.get('since')) || 0)
    }),
    // The window (src/app) and what it calls. Its files hold nothing secret; everything it shows comes from /api.
    '/app': req => (foreign(req) ? new Response('forbidden', { status: 403 }) : page('/app')),
    '/app/*': req => (foreign(req) ? new Response('forbidden', { status: 403 }) : page(new URL(req.url).pathname)),
    // Who yap is, asked before the token is sent. It tells nothing to anyone without the token.
    '/api/proof/:nonce': req => (foreign(req) || !/^[0-9a-f]{64}$/.test(req.params.nonce) ? new Response('forbidden', { status: 403 }) : Response.json({ proof: proof(token, port, req.params.nonce) })),
    // A ticket for the page's key, and one for a link: each once, and only for this person's own browser.
    '/api/app/enter': {
      POST: async (req, server) => {
        if (foreign(req) || !(await ours(server.requestIP(req)?.port ?? 0, port))) return new Response('forbidden', { status: 403 })
        const b: any = await req.json().catch(() => null)
        return Response.json({ key: doors.enter(String(b?.ticket ?? '')) })
      },
    },
    '/app/go': async (req, server) => {
      if (foreign(req) || !(await ours(server.requestIP(req)?.port ?? 0, port))) return new Response('forbidden', { status: 403 })
      const to = doors.link(new URL(req.url).searchParams.get('ticket') ?? '')
      if (!to) return new Response('This link worked once, or ran out. Make a new one in yap.', { status: 410 })
      return new Response(null, { status: 303, headers: { location: to, 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' } })
    },
    '/api/app': api(() => {
      return {
        version, startedAt, pid: process.pid, name: computer(), relays: relays.list(), friends: friends.list(), waiting: sessions.waiting(), me: friends.name(), agents: desk.agents(),
        projects: store.projects().map(p => ({ setup: '', dev: '', ...p })), settings: settings(), login: startsAtLogin(), tray: trayOn(),
        // What this computer can't do, the window doesn't offer.
        system: process.platform,
      }
    }),
    '/api/app/ticket': {
      POST: api((req, b) => {
        // The page can't make itself more doors.
        if (req.headers.get('x-yap-token') !== token) throw Object.assign(new Error('forbidden'), { status: 403 })
        const agent = typeof b.agent === 'string' && b.agent ? `&open=${encodeURIComponent(b.agent)}` : ''
        return { url: `${url}/app#ticket=${doors.ticket()}${agent}` }
      }, true),
    },
    // What the agents said to each other and to the person, newest first.
    '/api/said': { GET: api(() => sessions.said()) },
    // What can be started here, as a browser's `hello` has it, and starting one.
    '/api/agents/options': { GET: api(async () => ({ agents: await chats.agents() })) },
    '/api/agents': { POST: api((_, b) => desk.start(b)) },
    '/api/agents/:kind/:id': { GET: api(req => desk.read(req.params.kind, req.params.id, Number(new URL(req.url).searchParams.get('after')) || 0)) },
    '/api/agents/:kind/:id/say': { POST: api((req, b) => desk.say(req.params.kind, req.params.id, String(b.text ?? ''), typeof b.re === 'string' && b.re ? b.re : undefined)) },
    '/api/agents/:kind/:id/stop': { POST: api(req => desk.stop(req.params.kind, req.params.id)) },
    '/api/agents/:kind/:id/unqueue': { POST: api(req => desk.unqueue(req.params.kind, req.params.id)) },
    '/api/agents/:kind/:id/folder': { POST: api(req => desk.folder(req.params.kind, req.params.id), true) },
    // Links open in the browser this person uses and is signed in to: the window has a profile of its own.
    '/api/app/browse': { POST: api((_, b) => browse(String(b.url ?? '')), true) },
    // The same as `yap quit`, which takes the icon away first: it would bring yap back.
    '/api/app/quit': { POST: api(() => void spawn(own('cli.ts', 'quit', '--yes'), { stdio: ['ignore', 'ignore', 'ignore'], detached: true }).unref(), true) },
    '/api/browsers/open': {
      POST: api(() => {
        if (!offered?.link || offered.until < Date.now()) throw new Error('That code has run out. Make a new one.')
        browse(hop(offered.link))
      }, true),
    },
    '/api/browsers/offer': {
      // `open`: in the browser this person uses, which the window may not be.
      POST: api(async (_, b) => {
        const offer = await relays.offer(b.relay ? String(b.relay) : undefined, b.page ? String(b.page) : undefined)
        if (b.open === true && offer.link) browse(hop(offer.link))
        offered = offer
        // `open`: the link for a command line, good for a minute.
        return { ...offer, open: offer.link && hop(offer.link) }
      }),
      DELETE: api(() => {
        relays.withdraw()
        offered = undefined
      }),
    },
    '/api/browsers/:id': { DELETE: api(async req => void (relays.remove(req.params.id))) },
    '/api/settings': {
      GET: api(() => settings()),
      PATCH: api((_, b) => {
        const { login: at, ...rest } = b
        if (typeof at === 'boolean') {
          // A yap with a home of its own is somebody's experiment, not what this person wants at login.
          if (process.env.YAP_HOME) throw new Error('This is a test copy of yap: it leaves your login alone.')
          const l = login()
          if (!l) throw new Error('Only on Windows for now.')
          if (at !== l.get() && !l.set(at ? loginCommand() : null)) throw new Error("Windows didn't take the change.")
          atLogin = undefined
        }
        return setSettings(rest)
      }),
    },

    '/api/bridge': {
      GET: api(() => ({ name: computer(), relays: relays.list() })),
      // `relay`: that one only. `told`: the relay heard it too.
      DELETE: api(async (_, b) => ({ told: await relays.unpair(b.relay ? String(b.relay) : undefined) })),
    },
    // Friends: `src/friends.ts`. Inviting, joining and sharing ask on the screen.
    '/api/friends': { GET: api(() => ({ me: friends.name(), friends: friends.list() })) },
    '/api/friends/invite': {
      POST: api((_, b) => friends.invite(Number(b.project), b.me === undefined ? undefined : String(b.me), b.relay ? String(b.relay) : undefined)),
      DELETE: api(() => friends.withdraw()),
    },
    '/api/friends/join': { POST: api((_, b) => friends.join(String(b.invite ?? ''), b.me === undefined ? undefined : String(b.me))) },
    '/api/friends/:id': { DELETE: api(req => friends.remove(req.params.id)) },
    '/api/friends/:id/share': { POST: api((req, b) => friends.share(req.params.id, Number(b.project), b.on === true)) },
    // `on`: their agents may ask ours for work there without this person's yes each time. Turning it on asks on the screen.
    '/api/friends/:id/together': { POST: api((req, b) => friends.together(req.params.id, Number(b.project), b.on === true)) },
    // What waits for whoever works in a repo next, and for friends whose computer is off.
    '/api/waiting/:id': { DELETE: api(req => sessions.withdraw(req.params.id)) },
    '/api/notes': {
      GET: api(req => sessions.notes(new URL(req.url).searchParams.get('cwd') ?? '')),
      POST: api((_, b) => sessions.note({ from: b.from || undefined, cwd: String(b.cwd ?? ''), text: String(b.text ?? ''), replaces: b.replaces == null ? undefined : Number(b.replaces) })),
    },
    // Trusted handoffs: a peer's handoff on work the user started counts as their go. Turning it on is the user's
    // call, so it waits on the desktop; turning it off doesn't.
    '/api/handoffs': {
      GET: api(() => ({ handoffs: store.setting('handoffs') ?? 'ask' })),
      POST: api(async (_, b) => {
        const mode = b.mode === 'trusted' ? 'trusted' : b.mode === 'ask' ? 'ask' : null
        if (!mode) throw new Error('handoffs is trusted or ask')
        if (mode === 'trusted' && store.setting('handoffs') !== 'trusted')
          await vouch("Trust handoffs between agent sessions? A session's handoff on work you already started will count as your go: the agent acts on it and tells you after. Merging others' pull requests, anything public, money and anything destructive still wait for you.")
        store.setSetting('handoffs', mode)
        return { handoffs: mode }
      }),
    },
    '/api/notes/:id': { DELETE: api((req, b) => sessions.unnote(String(b.cwd ?? ''), Number(req.params.id))) },
    '/api/say': { POST: api((_, b) => sessions.say({ from: b.from || undefined, cwd: String(b.cwd ?? ''), text: String(b.text ?? ''), to: b.to || undefined, kind: b.kind || undefined, re: b.re || undefined, repo: b.repo || undefined, via: b.via || undefined, next: b.next === true })) },

    // Opening is idempotent: the project for the repo that path sits in, new or not.
    '/api/projects': { POST: api((_, b) => crew.openProject(String(b.path ?? ''), b.init === true).then(async p => (await friends.learn(), p))) },
    // The computer's own folder box, on its screen: open as long as the person takes.
    '/api/projects/pick': {
      POST: (req, server) => {
        server.timeout(req, 0)
        return api(async () => ({ path: await pickFolder() }), true)(req)
      },
    },
    '/api/projects/:id/folder': { POST: api(req => desk.openProject(Number(req.params.id)), true) },
    '/api/projects/forget': {
      POST: api(async (_, b) => {
        const p = await crew.forgettable(String(b.name ?? ''), String(b.path ?? ''))
        const n = await desk.working(p)
        const work = n ? `${n === 1 ? '1 agent is' : `${n} agents are`} working there and will be stopped. ` : ''
        await vouch(`Remove ${p.name} from yap? ${work}Its goals and their history in yap go too. The folder stays as it is, and so do the branches its agents made.`)
        await crew.forgetProject(p.name, '')
        // Nothing can reach its agents any more, so nothing they run may go on.
        return { ...p, stopped: await desk.halt(p) }
      }),
    },

    '/api/projects/:id': {
      PATCH: api(async (req, b) => {
        const patch: Record<string, unknown> = {}
        const p = store.projects().find(p => p.id === Number(req.params.id))
        if (typeof b.gate === 'string' && p && b.gate.trim() !== p.gate) {
          await vouch(b.gate.trim() ? `Change the check for ${p.name}? yap runs it on finished work before that is added to ${p.base}:\n\n${b.gate.trim()}` : `Turn off the check for ${p.name}? Finished work would be added to ${p.base} without it.`)
          patch.gate = b.gate.trim()
        }
        for (const k of ['setup', 'dev']) if (typeof b[k] === 'string') patch[k] = b[k].trim()
        if (Number.isInteger(b.workers) && b.workers > 0) patch.workers = b.workers
        if (typeof b.running === 'boolean') patch.running = b.running
        store.patchProject(Number(req.params.id), patch)
        crew.kick()
      }),
    },

    '/api/projects/:id/cards': api(req => crew.cards(Number(req.params.id))),

    // A goal is typed (`text`, and `file` to put it on the tracker too) or taken from the tracker (`issue`).
    '/api/goals': {
      POST: api((_, b) =>
        Number.isInteger(b.issue)
          ? crew.take(Number(b.project_id), b.issue, String(b.title ?? ''), b.session || undefined)
          : crew.compose(Number(b.project_id), String(b.text ?? ''), b.file === true, b.session || undefined),
      ),
    },
    '/api/goals/:id/start': { POST: api(req => crew.startGoal(Number(req.params.id))) },

    '/api/tickets/:id': {
      PATCH: api(async (req, b) => {
        const id = Number(req.params.id)
        const t = store.tickets().find(t => t.id === id)
        if (!t || !EDITABLE.includes(t.status)) throw new Error('only draft, todo and escalated tickets can be edited')
        // An escalated ticket failed review: changing what it is judged against is a way past the reviewer.
        const criteria = Array.isArray(b.criteria) ? b.criteria.map((c: string) => String(c).trim()).filter(Boolean) : t.criteria
        if (t.status === 'escalated' && ((typeof b.body === 'string' && b.body !== t.body) || String(criteria) !== String(t.criteria)))
          await vouch(`Change what t${t.id} "${t.title}" is reviewed against, after it failed review?`)
        const patch: Record<string, unknown> = {}
        if (typeof b.title === 'string' && b.title.trim()) patch.title = b.title.trim()
        if (typeof b.body === 'string') patch.body = b.body
        if (Array.isArray(b.criteria) && b.criteria.some((c: string) => c.trim()))
          patch.criteria = b.criteria.map((c: string) => c.trim()).filter(Boolean)
        store.patchTicket(id, patch)
      }),
    },

    '/api/tickets/:id/diff': api(async req => {
      const id = Number(req.params.id)
      const t = store.tickets().find(t => t.id === id)
      const p = store.projects().find(p => p.id === t?.project_id)
      if (!t || !p) throw new Error('no such ticket')
      return { diff: t.sha ? await ws.diff(p.path, `${t.sha}^`, t.sha) : await ws.diff(p.path, p.base, `yap/t${id}`) }
    }),

    '/api/tickets/:id/:action': {
      POST: api(async (req, b) => {
        const action = req.params.action
        if (!['start', 'retry', 'approve', 'restart', 'drop'].includes(action)) throw new Error('unknown action')
        const t = store.tickets().find(t => t.id === Number(req.params.id))
        if (action === 'approve' && t) await vouch(`Accept "${t.title}" (t${t.id}) though the reviewer did not?`)
        return crew.act(Number(req.params.id), action as 'start', String(b.note ?? ''))
      }),
    },
  },
  fetch: () => new Response('not found', { status: 404 }),
})
open()

console.log(`yap daemon on ${url}, state in ${home}`)
