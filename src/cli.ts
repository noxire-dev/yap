#!/usr/bin/env bun
import type { Connection } from './bridge'
import type { FriendView } from './friends'
import './clean' // first: what the others read is right after it
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SETTINGS, type Settings, build, dir, home, port, setSettings, settings, url, version } from './env'
import { STALE, ago } from './sessions'
import { hookLauncher, kept, own, spawn, spawnSync, which } from './start'
import { login } from './startup'
import { installed, steps, uninstall, update } from './install'
import { build as buildTray, busy, chatting, leave, loginCommand, renewLogin, tray, trayOn } from './tray'
import { browse, openWindow, proof } from './window'
import { type Client, type State, Tui, reader, sheet, status, useColor } from './tui'

type Bridge = { relays: Connection[] }

const USAGE = `yap                 open the board (starts the daemon if it isn't running)
yap app [<agent>]   open yap's window: every agent, project and connected browser; with an agent's id, at that one
yap status          every project's rail
yap show <ticket>   one ticket: criteria, verdicts, what was done, journal
yap goal <text>     plan tickets for this repo from a sentence (--rinai files it as an issue too); run from a
                    session, its summary comes back to that session when the goal lands
yap take <issue>    plan tickets from an issue on this repo's Rinai board
yap go [<goal>]     start this repo's drafted tickets, or only that goal's
yap init            make this directory a git repo so the crew can work in it
yap gate [<cmd>]    the command run on every merged result before the base moves; '' turns it off
yap forget [name]   take this repo's project (or the named one) off the board
yap herdr <board|new|go> [popup|tab]   what the Herdr plugin's actions run
yap setup           connect this machine's agents: the plugin in Claude Code, yap's tools in Codex and Cursor
yap update          get the newest yap, and connect the agents again
yap uninstall [--yes]  take yap off this computer: its plugin, hooks, icon and command. What it knows stays in
                    ~/.yap; --yes also while agents are working
yap hooks           how to get the Claude Code hooks (the plugin), and takes out ones an older yap installed
yap sessions        the Claude Code sessions the hooks have seen, and what each is doing
yap say [--next] [--question|--blocker] [--re <id>] [--repo <name>] ['@id'] <text>
                    message the other sessions in this repo, or one of them, or @user for the person;
                    --next leaves it for whoever works here next: one agent reads it, as it starts;
                    --repo reaches the sessions of another repo, by its directory's name;
                    a question or blocker stays on your list until a reply with --re <its id>
yap waiting [-d <id>]  what is left for whoever works here next, or for a friend whose computer is off, and
                    who read it; -d takes one back
yap doing <text>    say what this session is working on, one line its peers and the user see; '' clears it
yap inbox           what sessions in this repo said to the user, and how background sessions ended
yap spawn [--codex] [--skills <a,b>] <text>  start a background Claude Code (or Codex) session here on that task; its last word comes back to you. --skills: a lean one, only yap and those plugins or skills
yap spawns [<id>]    the background sessions yap started, and how each ended; with an id, what it does as it goes, live
yap mcp             yap as an MCP server on stdio, for agents without hooks (Codex, Cursor, Zed)
yap config [<key> [<value>]]  yap's settings: spawns, how many background sessions run at once (3); notify, what
                    the icon tells you (all, asks or off); awake, no sleep while an agent works (true or
                    false); wake, an idle agent is woken to read a message (true or false)
yap handoffs [trusted|ask]  whether an agent acts on another session's handoff of work you started (trusted,
                    confirmed on the desktop) or asks you first (ask, the default)
yap pair [<relay> [<page>]]  let one more browser reach this machine, through Rinai's relay or your own (and the page
                    of yours that takes the code): opens the page to
                    connect, and prints the code. Browsers already connected stay connected. On Windows yap then
                    starts when you log in, so the machine is there when you open the page
yap startup [on|off]  whether yap starts when you log in (Windows)
yap tray             put yap's icon by the clock (Windows). It starts yap, and brings it back if it stops
yap quit [--yes]     end yap and its icon; --yes also while agents are working
yap unpair [<relay>|<id>]  disconnect everything, or one relay, or the browser with that id, and forget the keys
yap bridge           the relays this machine is connected to, and the browsers on each
yap invite [--name <you>]  invite a friend to this repo's project: your agents and theirs in it see and message each other.
                    Prints an invite that works once, for ten minutes; your screen asks first
yap join <invite> [--name <you>]  take a friend's invite
yap friends [remove <friend>]  who you are connected to and what you share; an agent reaches theirs with
                    yap say '@<friend>/<session>' <text>, or '@<friend>' for one of theirs, or their next
yap share <friend>  share this repo's project with a friend you have. They share it too before agents see each other
yap unshare <friend>  stop sharing it
yap together <friend> [off]  in this repo, their agents may ask yours for work and yours do it without asking you
                    each time; your screen asks first
yap note [--replaces <id>] <text>  pin a note on this repo's board for every session, now and later; --replaces
                    takes the note it supersedes down in the same step, -d <id> takes one down
yap notes [<id>]    this repo's board, or one note of it
yap claim <path> <why>   tell the other sessions you're working under that file or directory; they're warned before editing there
yap release <id> | --mine   end a claim early, or every one of yours
yap claims          this repo's live claims, every worktree
yap approve <text>  ask the user for a yes, on their screen, that every session in this repo may act on for a day:
                    nobody has to carry a go from one agent to the next
yap approvals       what the user approved in this repo that still stands
yap revoke <id>     take an approval back
yap start | stop    the daemon in the background; stop kills running agents and requeues their tickets. With the icon on,
                    yap comes back by itself: \`yap quit\` ends both
yap serve           the daemon in the foreground
yap help            this list; yap <command> --help, the lines about one command`

/** The session a command speaks as: the harness's YAP_SESSION, else Claude Code's or Codex's own id; none is the user. */
const me = process.env.YAP_SESSION || process.env.CLAUDE_CODE_SESSION_ID || process.env.CODEX_THREAD_ID

// Written by the daemon on its first start; read on every call, so a fresh daemon's token is picked up.
const token = () => {
  try {
    return readFileSync(join(home, 'token'), 'utf8').trim()
  } catch {
    return ''
  }
}

class NotYap extends Error {}
/** With yap down any program can answer on its port, and the token would be good again once yap is back: whoever answers shows first that it has it too. */
async function known(signal?: AbortSignal | null): Promise<Record<string, string>> {
  const mine = token()
  if (!mine) return {}
  const nonce = randomBytes(32).toString('hex')
  const r = await fetch(`${url}/api/proof/${nonce}`, { signal: signal ?? undefined, redirect: 'error' })
  const said: any = await r.json().catch(() => null)
  if (said?.proof !== proof(mine, port, nonce)) throw new NotYap(`what answers on ${url} can't show that it is your yap, so nothing was sent to it. A yap from before this check: end it with Quit on its icon, or restart the computer. Another program: set YAP_PORT`)
  return { 'x-yap-token': mine }
}
/** Every request of this command to the daemon. */
const ask = async (path: string, init: RequestInit = {}) => fetch(url + path, { ...init, headers: { ...(await known(init.signal)), ...(init.headers as Record<string, string>) } })

class HttpClient implements Client {
  async get<T>(path: string) {
    return this.read(await ask(path)) as Promise<T>
  }

  async send(method: 'POST' | 'PATCH' | 'DELETE', path: string, body: object = {}) {
    return this.read(await ask(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  }

  private async read(res: Response) {
    const data: any = await res.json().catch(() => {
      throw new Error(res.status === 403 ? 'the daemon refused the request: ~/.yap/token is missing or stale' : `something that isn't yap answers on ${url}; set YAP_PORT`)
    })
    if (!res.ok) throw Object.assign(new Error(data?.error ?? res.statusText), { code: data?.code })
    return data
  }

  watch(ping: () => void, down: (isDown: boolean) => void) {
    void (async () => {
      for (;;) {
        try {
          const res = await ask('/api/stream')
          down(false)
          for await (const _ of res.body!) ping()
        } catch {
          down(true)
          await Bun.sleep(1000)
        }
      }
    })()
  }
}

const api = new HttpClient()
const running = (): Promise<State | null> => {
  const had = token()
  return ask('/api/state', { signal: AbortSignal.timeout(500) }).then(
    async r => {
      if (r.ok) return r.json().catch(() => null) as Promise<State | null>
      // A yap on its way up takes the port before it writes its token: what was asked in between is asked again.
      if (r.status === 503 || (r.status === 403 && token() !== had)) return Bun.sleep(50).then(running)
      // 403 is a yap daemon whose token this client can't read; anything else on the port isn't yap.
      if (r.status === 403) throw new Error('the daemon refused the request: ~/.yap/token is missing or stale')
      throw new Error(`something that isn't yap answers on ${url}; set YAP_PORT`)
    },
    e => {
      if (e instanceof NotYap) throw e
      return null
    },
  )
}

async function daemon() {
  const s = await running()
  if (s) {
    // Replaced by newer code from the same checkout, or by a newer release from another copy (the Claude Code
    // plugin runs from its own), never by an older one; and only once no ticket or spawn is mid-flight.
    const newer = s.dir === dir ? s.build !== build : Bun.semver.order(version, s.version ?? '0.0.0') > 0
    if (!newer || Object.keys(s.activity).length) return
    if ((await api.get<{ done?: number }[]>('/api/spawns')).some(sp => !sp.done)) return
    await api.send('POST', '/api/stop')
    // The new one takes the port before anything else, so the old one has to have let go of it.
    for (let i = 0; i < 50 && (await running().catch(() => null)); i++) await Bun.sleep(100)
    await Bun.sleep(200)
  }
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const log = openSync(join(home, 'daemon.log'), 'a')
  // From home: it lives on after the folder this was typed in, and takes nothing from it.
  const it = spawn(own('server.ts'), { cwd: home, detached: true, stdio: ['ignore', log, log], windowsHide: true })
  it.unref()
  // After a crash it has its journal to read first. One that ended may have found another yap on its way up.
  for (const from = Date.now(); Date.now() - from < (it.exitCode === null ? 25_000 : 10_000); ) {
    if (await running()) return
    await Bun.sleep(100)
  }
  throw new Error(`the daemon did not start. See ${join(home, 'daemon.log')}`)
}

/**
 * The repo yap is about. Inside a Herdr plugin pane or action the process starts in the plugin's own
 * directory, so the focused pane's directory comes from Herdr instead.
 */
function target() {
  if (process.env.YAP_CWD) return process.env.YAP_CWD
  try {
    const c = JSON.parse(process.env.HERDR_PLUGIN_CONTEXT_JSON ?? '{}')
    if (c.focused_pane_cwd || c.workspace_cwd) return String(c.focused_pane_cwd || c.workspace_cwd)
  } catch {}
  return process.cwd()
}

const seenFile = join(home, 'seen')
const readSeen = () => {
  try {
    return Number(readFileSync(seenFile, 'utf8')) || 0
  } catch {
    return 0
  }
}

// Alternate screen, hidden cursor, mouse reporting (SGR), bracketed paste.
const SCREEN_ON = '\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[?2004h'
const SCREEN_OFF = '\x1b[?2004l\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l'

async function board() {
  await daemon()
  const { stdin, stdout } = process
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('the board needs a terminal. Try `yap status`.')

  const screen = (on: boolean) => {
    stdin.setRawMode(on)
    stdout.write(on ? SCREEN_ON : SCREEN_OFF)
  }

  const tui = new Tui(
    api,
    {
      get columns() {
        return stdout.columns
      },
      get rows() {
        return stdout.rows
      },
      write: s => void stdout.write(s),
    },
    {
      cwd: target(),
      seen: readSeen(),
      open: process.env.YAP_OPEN === 'new' ? 'new' : undefined,
      quit() {
        screen(false)
        writeFileSync(seenFile, String(Date.now()))
        process.exit(0)
      },
    },
  )

  useColor(!process.env.NO_COLOR)
  screen(true)
  const read = reader()
  // One at a time, in order: a key must see the state the key before it left.
  let queue = Promise.resolve()
  stdin.on('data', d => {
    for (const k of read(d.toString())) queue = queue.then(() => tui.key(k))
  })
  stdout.on('resize', () => tui.render())
  await tui.start()
}

/** A Herdr plugin action: open the board on the focused pane's repo, or start its drafts. */
async function herdr(what: string | undefined, placement: 'popup' | 'tab') {
  const bin = process.env.HERDR_BIN_PATH || 'herdr'
  const cwd = target()
  const toast = (title: string, body: string) => {
    try {
      spawn([bin, 'notification', 'show', title, '--body', body], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true })
    } catch {} // no Herdr to show it
  }
  try {
    if (what === 'go') {
      const p = await here()
      const s = (await running())!
      const goals = new Set(s.tickets.filter(t => t.project_id === p.id && t.status === 'draft').map(t => t.goal_id))
      for (const g of goals) await api.send('POST', `/api/goals/${g}/start`)
      return void toast('yap', goals.size ? `started ${p.name}'s drafts` : `nothing drafted on ${p.name}`)
    }
    if (what !== 'board' && what !== 'new') throw new Error('yap herdr <board|new|go> [popup|tab]')
    await daemon()
    const args = ['plugin', 'pane', 'open', '--plugin', 'yap', '--entrypoint', 'board', '--placement', placement, '--env', `YAP_CWD=${cwd}`, '--focus']
    if (what === 'new') args.push('--env', 'YAP_OPEN=new')
    const r = spawnSync([bin, ...args], { windowsHide: true })
    if (r.exitCode !== 0) throw new Error(r.stderr.toString().trim() || `herdr exited ${r.exitCode}`)
  } catch (e: any) {
    // An action has no terminal to print to; a toast is the only place an error can be seen.
    toast('yap', String(e?.message ?? e))
    throw e
  }
}

// The project for the current directory, for the one-shot commands agents and scripts use.
async function here(init = false) {
  await daemon()
  return api.send('POST', '/api/projects', { path: target(), init }) as Promise<{ id: number; name: string; tracker: string | null }>
}

/**
 * `yap setup`: every agent on this machine, connected. Claude Code gets the plugin (hooks, which can stop a
 * command); Codex and Cursor get `yap mcp`. Each runs on its own sign-in and plan; yap never sees either.
 */
function setup(installer = false) {
  const has = (bin: string) => !!which(bin)
  const run = (...cmd: string[]) => spawnSync(cmd, { stdio: ['ignore', 'pipe', 'pipe'] })
  const out: string[] = []

  const removed = unhook()
  const plugin = /\byap@yap\b/.test(has('claude') ? run('claude', 'plugin', 'list').stdout.toString() : '')
  // The plugin reads this copy, so an update is one update. Added again, it takes the place of one that came from GitHub.
  const add = () => run('claude', 'plugin', 'marketplace', 'add', dir)
  if (!has('claude')) out.push('Claude Code: not installed. Install it, sign in, then run `yap setup` again.')
  else if (plugin) {
    // A Claude Code that keeps a copy of a plugin takes the new one.
    if (installed && add().success) run('claude', 'plugin', 'update', 'yap@yap')
    out.push('Claude Code: the yap plugin is already in.')
  } else {
    add()
    const r = run('claude', 'plugin', 'install', 'yap@yap')
    out.push(r.success ? 'Claude Code: installed the yap plugin. Sessions started from now on use it.' : `Claude Code: installing the plugin failed (${r.stderr.toString().trim() || r.exitCode}). Run \`claude plugin install yap@yap\`.`)
  }
  if (removed) out.push(`Claude Code: took out ${removed} hooks an older yap put in your settings (backup: settings.json.bak-yap).`)

  // Codex's hooks speak Claude Code's format: the same adapter, through `yap hook`, which runs where sh doesn't. By
  // its full path: a hook runs in the repo, where a `yap` or a bunfig.toml may be somebody else's.
  const codex = join(homedir(), '.codex', 'hooks.json')
  if (!has('codex')) out.push('Codex: not installed.')
  else {
    let cfg: { hooks?: Record<string, unknown[]> } | null = {}
    try {
      if (existsSync(codex)) cfg = JSON.parse(readFileSync(codex, 'utf8'))
    } catch {
      cfg = null
    }
    if (!cfg) out.push(`Codex: ${codex} isn't plain JSON, so it is left alone.`)
    else {
      const hook = hookLauncher(home)
      mkdirSync(join(home, 'bin'), { recursive: true })
      writeFileSync(hook.file, hook.text)
      const on = (event: string, ev: string, o: object = {}) => ({ ...o, hooks: [{ type: 'command', command: `${hook.command} ${ev} codex`, timeout: event === 'SessionEnd' ? 3 : 10 }] })
      const ours: Record<string, object> = {
        SessionStart: on('SessionStart', 'start'),
        UserPromptSubmit: on('UserPromptSubmit', 'prompt'),
        Stop: on('Stop', 'stop'),
        PreToolUse: on('PreToolUse', 'pre', { matcher: 'Bash|apply_patch' }),
        PostToolUse: on('PostToolUse', 'post', { matcher: 'Bash|apply_patch' }),
        SessionEnd: on('SessionEnd', 'end'),
      }
      const hooks = { ...cfg.hooks }
      // What an older yap put there goes: it looked `yap` up by name.
      const old = (g: unknown) => /"command":"yap hook \w+ codex"/.test(JSON.stringify(g))
      for (const [event, entry] of Object.entries(ours)) hooks[event] = [...(hooks[event] ?? []).filter(g => !old(g) && JSON.stringify(g) !== JSON.stringify(entry)), entry]
      if (JSON.stringify(hooks) === JSON.stringify(cfg.hooks)) out.push("Codex: yap's hooks are already in.")
      else {
        mkdirSync(join(homedir(), '.codex'), { recursive: true })
        writeFileSync(codex, JSON.stringify({ ...cfg, hooks }, null, 2) + '\n')
        out.push(`Codex: added yap's hooks to ${codex}. Codex runs a hook only once you trust it: open \`codex\`, type /hooks and trust the six yap ones.`)
      }
    }
  }

  const [command, ...args] = kept('cli.ts', 'mcp')
  const now = JSON.stringify({ command, args })
  const cursor = join(homedir(), '.cursor')
  if (!existsSync(cursor)) out.push('Cursor: not installed.')
  else {
    const file = join(cursor, 'mcp.json')
    let cfg: { mcpServers?: Record<string, unknown> } | null = {}
    try {
      if (existsSync(file)) cfg = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      cfg = null
    }
    const had = JSON.stringify(cfg?.mcpServers?.yap)
    if (!cfg) out.push(`Cursor: ${file} isn't plain JSON, so it is left alone. Add "yap": ${now} under mcpServers.`)
    // One that looks `yap` up by name is an older yap's; one with Bun's flags is ours, from where yap was then. Any other is the person's own.
    else if (had && (had === now || !(had === '{"command":"yap","args":["mcp"]}' || had.includes('--no-env-file')))) out.push('Cursor: yap is already in its MCP servers.')
    else {
      writeFileSync(file, JSON.stringify({ ...cfg, mcpServers: { ...cfg.mcpServers, yap: { command, args } } }, null, 2) + '\n')
      out.push(`Cursor: added yap to ${file}.`)
    }
  }
  // The installer's reader wants what was done, not what is missing.
  if (installer) return out.filter(l => !/^(Codex|Cursor): not installed/.test(l)).join('\n')
  out.push(`Another agent that takes MCP servers: ${now}`)
  out.push('', "Each agent runs on your own plan: sign in inside it if you haven't (`claude`, `codex login`). yap never sees the sign-in.")
  return out.join('\n')
}

/**
 * `yap hook <event> [codex]`: one agent hook, as hooks/yap.sh is for Claude Code, where sh isn't there (Codex on
 * Windows runs hooks through cmd). The event's JSON to the daemon, its answer out. Never fails: a hook must not
 * break the session.
 */
async function hook(event: string, codex: boolean) {
  if (process.env.YAP_AGENT) return
  try {
    const input = await new Response(Bun.stdin.stream()).text()
    if (event === 'start') await daemon()
    const id = (me || (JSON.parse(input).session_id ?? '')).replace(/[^\w-]/g, '')
    const cursor = join(home, 'sessions', `${id}.cursor`)
    let ack = ''
    try {
      ack = readFileSync(cursor, 'utf8').trim()
    } catch {}
    const q = new URLSearchParams({ ...(ack ? { ack } : {}), ...(me ? { session: me } : {}), ...(codex ? { for: 'codex' } : {}), ...(process.env.HC_TERMINAL_ID ? { terminal: process.env.HC_TERMINAL_ID } : {}) })
    const res = await ask(`/api/hook/${event}?${q}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: input, signal: AbortSignal.timeout(2000) })
    const body = await res.text()
    if (!res.ok) return
    if (body !== '{}') process.stdout.write(body)
    if (!id) return
    if (event === 'end') rmSync(cursor, { force: true })
    const seq = res.headers.get('x-yap-seq')
    if (seq && /^\d+$/.test(seq)) {
      mkdirSync(join(home, 'sessions'), { recursive: true })
      writeFileSync(cursor, seq)
    }
  } catch {}
}

/** Take out the hooks `yap hooks --install` once put in the user's settings: the plugin carries them now. */
function unhook() {
  const file = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'settings.json')
  let settings: any
  try {
    settings = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return 0
  }
  let n = 0
  for (const [event, groups] of Object.entries<any[]>(settings.hooks ?? {})) {
    const kept = groups.filter(g => !JSON.stringify(g).includes('/api/hook/'))
    n += groups.length - kept.length
    if (kept.length) settings.hooks[event] = kept
    else delete settings.hooks[event]
  }
  if (n) {
    writeFileSync(`${file}.bak-yap`, readFileSync(file))
    writeFileSync(file, JSON.stringify(settings, null, 2) + '\n')
  }
  return n
}

/** `yap mcp`: stdout carries only JSON-RPC, so anything else goes to stderr. */
async function mcp() {
  const { YapLocal } = await import('../sdk/local')
  const { rpc } = await import('./mcp')
  await daemon()
  const yap = await YapLocal.connect({ fetcher: async (to, init) => (await known(init.signal), fetch(to, init)) })
  // A session the hooks or a harness already report for (YAP_SESSION) is theirs to join and leave.
  const session = yap.session(me || `mcp-${crypto.randomUUID().slice(0, 8)}`, target())
  const out = (m: unknown) => m && process.stdout.write(JSON.stringify(m) + '\n')
  for await (const line of console) {
    if (!line.trim()) continue
    let m: any
    try {
      m = JSON.parse(line)
    } catch {
      out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } })
      continue
    }
    out(await rpc(session, !me, m, version))
  }
  if (!me) await session.leave().catch(() => {})
}

const ended = (s: { ok?: boolean; stopped?: true }) => (s.stopped ? 'stopped' : s.ok ? 'finished' : 'failed')

const [cmd, ...rest] = process.argv.slice(2)
/** The usage lines about `c`: those naming it before their description. */
const helpFor = (c: string) => USAGE.split(/\n(?=yap )/).filter(e => e.split('\n')[0].split(/\s{2,}/)[0].split(' ').slice(1).includes(c))
const HELP = ['help', '--help', '-h']
const cols = process.stdout.columns || 100
try {
  useColor(!!process.stdout.isTTY && !process.env.NO_COLOR)
  if (!cmd) await board()
  else if (cmd === 'help' || HELP.includes(cmd)) console.log(USAGE)
  else if (HELP.includes(rest[0] ?? '')) {
    const lines = helpFor(cmd)
    if (!lines.length) throw new Error(`no command ${cmd}; \`yap help\` lists them`)
    console.log(lines.join('\n'))
  }
  else if (cmd === 'serve') {
    mkdirSync(home, { recursive: true })
    process.chdir(home)
    await import('./server')
  }
  else if (cmd === 'start') {
    await daemon()
    const s = await running()
    if (s && s.dir !== dir) console.log(`yap already runs from another copy, ${s.dir}. \`yap stop\`, then \`yap start\` runs this one`)
    else if (s && s.build !== build) console.log('an older yap still runs, because agents are working. The first `yap` command after they are done starts the new one')
    // From the icon: a newer yap.exe is made ready for its next start. From an older yap's login entry: the icon takes over.
    if (rest[0] === '--tray') {
      try {
        buildTray()
      } catch {}
    } else if (!process.env.YAP_HOME && renewLogin()) await tray()
  } else if (cmd === 'app') {
    await daemon()
    openWindow((await api.send('POST', '/api/app/ticket', { agent: rest[0] })).url, home)
  } else if (cmd === 'tray') {
    const did = await tray()
    if (!process.env.YAP_HOME) renewLogin()
    console.log(did === 'already' ? "yap's icon is already by the clock" : did === 'renewed' ? "yap's icon is by the clock, the new version" : "yap's icon is by the clock. If you don't see it, look behind the ^ there and drag it out")
  } else if (cmd === 'quit') {
    const s = await running()
    const spawned = s ? (await api.get<{ done?: number }[]>('/api/spawns')).filter(x => !x.done).length : 0
    const chats = s ? await api.get<{ agents?: { kind: string; state: string }[] }>('/api/app').then(a => chatting(a.agents ?? []), () => 0) : 0
    const wait = busy(chats + spawned + Object.keys(s?.activity ?? {}).length)
    if (wait && !rest.includes('--yes')) throw new Error(wait)
    // The icon first: it would bring yap back.
    const icon = leave()
    const on = !!(await running())
    if (on) await api.send('POST', '/api/stop')
    for (let i = 0; on && (await running()); i++) {
      if (i > 50) throw new Error('yap was told to stop and still answers')
      await Bun.sleep(100)
    }
    console.log(on || icon ? 'yap has quit' : 'yap was not running')
  }
  else if (cmd === 'status') {
    const s = await running()
    console.log(s ? status(s, cols, readSeen()) : 'the daemon is not running. `yap` starts it.')
  } else if (cmd === 'show') {
    const id = Number(String(rest[0]).replace(/^t/, ''))
    const s = await running()
    const t = s?.tickets.find(t => t.id === id)
    if (!s || !t) throw new Error(`no ticket t${rest[0]}`)
    console.log(sheet(t, await api.get(`/api/events?ticket=${id}`), s.goals.find(g => g.id === t.goal_id), Math.min(cols, 110)).join('\n'))
  } else if (cmd === 'goal') {
    const file = rest.includes('--rinai')
    const text = rest.filter(a => a !== '--rinai').join(' ').trim()
    if (!text) throw new Error('yap goal <what you want done>')
    const p = await here()
    const g = await api.send('POST', '/api/goals', { project_id: p.id, text, file, session: me })
    console.log(`goal ${g.id} on ${p.name}${g.issue ? ` (rinai #${g.issue})` : ''}: a planner is drafting tickets. \`yap status\` shows them, \`yap go ${g.id}\` starts them.${me ? ' Its summary comes back to this session when it lands.' : ''}`)
  } else if (cmd === 'take') {
    const n = Number(String(rest[0]).replace(/^#/, ''))
    const p = await here()
    const card = (await api.get<{ number: number; title: string }[]>(`/api/projects/${p.id}/cards`)).find(c => c.number === n)
    if (!card) throw new Error(`#${rest[0]} is not an open issue on ${p.tracker ?? 'this repo'}`)
    const g = await api.send('POST', '/api/goals', { project_id: p.id, issue: n, title: card.title, session: me })
    console.log(`goal ${g.id} on ${p.name} from #${n}: a planner is drafting tickets. \`yap go ${g.id}\` starts them.${me ? ' Its summary comes back to this session when it lands.' : ''}`)
  } else if (cmd === 'go') {
    // Starting work isn't undone, so anything but nothing or one goal id is refused before it starts a thing.
    const want = rest[0] === undefined ? undefined : Number(rest[0].replace(/^[g#]/i, ''))
    if (rest.length > 1 || (want !== undefined && !Number.isInteger(want))) throw new Error(`yap go takes nothing, or one goal's id, not ${rest.join(' ')}`)
    const p = await here()
    const s = (await running())!
    const goals = new Set(s.tickets.filter(t => t.project_id === p.id && t.status === 'draft' && (want === undefined || t.goal_id === want)).map(t => t.goal_id))
    if (want !== undefined && !goals.size) throw new Error(`goal ${want} has no drafts on ${p.name}`)
    for (const g of goals) await api.send('POST', `/api/goals/${g}/start`)
    console.log(goals.size ? `started the drafts of ${want === undefined ? `${goals.size} goal${goals.size === 1 ? '' : 's'}` : `goal ${want}`} on ${p.name}` : `nothing to start on ${p.name}: no drafts`)
  } else if (cmd === 'sessions') {
    if (!(await running())) throw new Error('the daemon is not running, so no session is being tracked')
    const list = await api.get<{ id: string; name: string; top: string; at: number; doing?: string; wants?: string; files: string[]; undelivered?: { from: string; text: string }[]; unanswered?: { id: string; kind: string; to: string[]; text: string }[] }[]>('/api/sessions')
    const show = (s: (typeof list)[number]) =>
      [
        `${s.id.slice(0, 8)}  ${ago(s.at).padStart(8)}  ${s.name ? `@${s.name}  ` : ''}${s.top}`,
        ...(s.doing ? [`          doing: ${s.doing}`] : []),
        ...(s.wants ? [`          waits for you in its own window: ${s.wants.replace(/\s+/g, ' ').slice(0, 120)}`] : []),
        ...(s.files.length ? [`          edited ${s.files.length}: ${s.files.slice(-3).join(', ')}`] : []),
        ...(s.undelivered ?? []).map(m => `          undelivered, from ${m.from}: ${m.text.split('\n')[0].slice(0, 80)}`),
        ...(s.unanswered ?? []).map(q => `          unanswered ${q.kind} ${q.id.slice(0, 8)} to ${q.to.join(', ')}: ${q.text.split('\n')[0].slice(0, 80)}`),
      ].join('\n')
    console.log(list.length ? list.map(show).join('\n') : 'no sessions')
  } else if (cmd === 'say') {
    let kind: string | undefined
    let re: string | undefined
    let repo: string | undefined
    let next: true | undefined
    for (;;) {
      if (rest[0] === '--question' || rest[0] === '--blocker') kind = rest.shift()!.slice(2)
      else if (rest[0] === '--next') (rest.shift(), (next = true))
      else if (rest[0] === '--re') (rest.shift(), (re = rest.shift()))
      else if (rest[0] === '--repo') (rest.shift(), (repo = rest.shift()))
      else break
    }
    const to = rest[0]?.startsWith('@') ? rest.shift() : undefined
    await daemon()
    const r = await api.send('POST', '/api/say', { from: me, cwd: target(), to, text: rest.join(' '), kind, re, repo, next })
    if (kind) console.log(`${kind} ${r.id.slice(0, 8)}: a reply with \`--re ${r.id.slice(0, 8)}\` takes it off your list`)
    const abroad = r.to.length && r.to.every((id: string) => id.includes('/'))
    const asleep = r.to.filter((id: string) => !r.woke.includes(id))
    const who = r.to[0]?.slice(1).split('/')[0]
    if (r.waiting === 'next') console.log('left for whoever works here next: one agent reads it, as it starts. `yap waiting` shows whether it was read')
    else if (r.waiting === 'there') console.log(`no agent of ${who}'s is there now: it waits on their computer, and their next one reads it`)
    else if (r.waiting === 'here') console.log(`${who}'s computer is not connected right now: it goes by itself when it is. No need to send it again, or to ask anybody to pass it on`)
    else if (abroad) console.log(`delivered to ${r.to.join(', ')}, on your friend's computer`)
    else if (r.to[0] === '@user') console.log("left in the user's inbox: `yap inbox` here, and the web through the relay")
    else console.log([r.woke.length && `${r.woke.join(', ')} was idle and is reading it now`, asleep.length && `left for ${asleep.join(', ')}: they read it on their next tool call or prompt`].filter(Boolean).join('; '))
  } else if (cmd === 'waiting') {
    await daemon()
    if (rest[0] === '-d') {
      await api.send('DELETE', `/api/waiting/${encodeURIComponent(String(rest[1] ?? '').replace(/^#/, ''))}`, {})
      console.log('taken back')
    } else {
      const all: { id: string; from: string; text: string; at: number; to: string; read?: { by: string; at: number } }[] = await api.send('POST', '/yap/waiting', { cwd: target() })
      console.log(all.length ? all.map(w => `${w.id.slice(0, 8)}  ${ago(w.at)}  ${w.from}, for ${w.to === 'next' ? 'whoever works here next' : `${w.to}, once their computer is on`}${w.read ? `: read by @${w.read.by} ${ago(w.read.at)}` : ''}\n      ${w.text.split('\n').join('\n      ')}`).join('\n') : 'nothing waits here. `yap say --next <text>` leaves something for whoever works here next')
    }
  } else if (cmd === 'doing') {
    if (!me) throw new Error('yap doing is for an agent session: run it from inside one')
    await daemon()
    await api.send('POST', '/yap/doing', { session: me, cwd: target(), text: rest.join(' ') })
    console.log(rest.join(' ').trim() ? 'the others see it next to your name' : 'cleared')
  } else if (cmd === 'inbox') {
    await daemon()
    const list: { id: string; kind: string; from: string; text: string; at: number; ok?: boolean; stopped?: true; re?: string }[] = await api.send('POST', '/yap/inbox', { cwd: target() })
    const head = (m: (typeof list)[number]) =>
      m.kind === 'spawn' ? `${m.from} ${ended(m)}` : m.kind === 'say' ? `${m.from}${m.re ? `, answering ${m.re.slice(0, 8)}` : ''}` : `${m.kind} ${m.id.slice(0, 8)} from ${m.from}`
    const show = (m: (typeof list)[number]) => [`${ago(m.at).padStart(8)}  ${head(m)}`, ...m.text.split(/\r?\n/).map(l => `          ${l}`)].join('\n')
    console.log(list.length ? list.slice(-20).map(show).join('\n') + (list.some(m => m.kind === 'question' || m.kind === 'blocker') ? '\n\nanswer one with `yap say --re <id> <text>`' : '') : 'nothing for you here')
  } else if (cmd === 'claim' || cmd === 'release' || cmd === 'claims') {
    await daemon()
    const cwd = target()
    if (cmd === 'claims') {
      const cs = await api.send('POST', '/yap/claims', { cwd })
      console.log(cs.length ? cs.map((c: any) => `${c.id}  @${c.name}  ${c.path}  for ${Math.max(0, Math.round((c.expires - Date.now()) / 60_000))}m: ${c.why}`).join('\n') : 'no claims')
    } else if (cmd === 'release' && rest[0] === '--mine') {
      const r = await api.send('POST', '/yap/release', { session: me, cwd, all: true })
      console.log(r.released ? `released ${r.released} claim${r.released === 1 ? '' : 's'}` : 'you held no claims')
    } else if (cmd === 'release') {
      await api.send('POST', '/yap/release', { session: me, cwd, id: rest[0] })
      console.log(`released ${rest[0]}`)
    } else {
      const r = await api.send('POST', '/yap/claim', { session: me, cwd, path: rest.shift() ?? '', why: rest.join(' ') })
      console.log(r.held ? `already claimed: ${r.held.path} by @${r.held.name}, ${r.held.why}. Ask them first: yap say '@${r.held.name}' <text>` : `claimed as ${r.id}: the others are warned before they edit there, for 20 minutes past your last edit under it. \`yap release ${r.id}\` ends it.`)
    }
  } else if (cmd === 'approve' || cmd === 'approvals' || cmd === 'revoke') {
    await daemon()
    const cwd = target()
    if (cmd === 'approve') {
      const a = await api.send('POST', '/yap/approve', { session: me, cwd, text: rest.join(' ') })
      console.log(`approved as ${a.id.slice(0, 8)}, until ${new Date(a.until).toLocaleString()}: every session in this repo can go by it. \`yap revoke ${a.id.slice(0, 8)}\` takes it back.`)
    } else if (cmd === 'revoke') {
      if (!rest[0]) throw new Error('yap revoke <id>; `yap approvals` lists them')
      await api.send('POST', '/yap/revoke', { session: me, cwd, id: rest[0] })
      console.log(`took ${rest[0]} back: agents ask you again`)
    } else {
      const all: { id: string; text: string; by: string; until: number }[] = await api.send('POST', '/yap/approvals', { cwd })
      console.log(all.length ? all.map(a => `${a.id.slice(0, 8)}  until ${new Date(a.until).toLocaleString()}, asked by ${a.by}\n          ${a.text}`).join('\n') : 'nothing is approved here')
    }
  } else if (cmd === 'spawn') {
    await daemon()
    // Codex when asked, or when it is the only agent here: the session runs on whichever plan the user has.
    // --skills a,b: a lean session, with none of the user's plugins or skills but yap and these.
    const at = rest.indexOf('--skills')
    const skills = at >= 0 ? rest.splice(at, 2)[1]?.split(',') : undefined
    if (at >= 0 && !skills?.[0]) throw new Error('yap spawn --skills <name,name> <text>: an installed plugin (ponytail) or a skill in ~/.claude/skills')
    const codex = rest[0] === '--codex' ? !!rest.shift() : !skills && !which('claude') && !!which('codex')
    const r = await api.send('POST', '/yap/spawn', { session: me, cwd: target(), text: rest.join(' '), agent: codex ? 'codex' : undefined, skills })
    console.log(`started @${r.id} in the background. It is a peer: \`yap say '@${r.id}'\` reaches it. Its last word comes ${me ? 'to this session when it finishes' : 'back in `yap spawns`'}.`)
  } else if (cmd === 'pair') {
    await daemon()
    // Said once it is clear that yap waits for the person and not for the relay.
    const waits = setTimeout(() => console.error('yap asks on your screen whether to let a browser in. Answer there, within two minutes.'), 1500)
    const { link, open, code, until, relay } = await api.send('POST', '/api/browsers/offer', { relay: rest[0], page: rest[1] }).finally(() => clearTimeout(waits))
    let up = false
    for (let i = 0; i < 50 && !up; i++) if (!(up = (await api.get<Bridge>('/api/bridge')).relays.some(r => r.relay === relay && r.connected))) await Bun.sleep(100)
    // A daemon with a home of its own is somebody's experiment, not what this person wants at login.
    const atLogin = !process.env.YAP_HOME && !!login()?.set(loginCommand())
    if (atLogin) await tray()
    // Only for a person at a terminal: a script or an agent that pairs gets the link to pass on.
    if (open && process.stdout.isTTY) browse(open)
    console.log(
      `${up ? `connected to ${relay}` : `paired with ${relay}, but the line is not up yet; \`yap bridge\` says when it is`}.\n\n` +
        `${link ? `Open this in the browser you want to use before ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}; it works once:\n\n  ${link}\n\nOr enter the code there` : 'Enter this code where you connect, within ten minutes; it works once'}:\n\n  ${code}\n\n` +
        `Keep it to yourself: whoever uses it can start agents in your registered projects and message their sessions. \`yap bridge\` lists your browsers and \`yap unpair\` takes them all back.` +
        (atLogin ? '\nyap now starts when you log in; `yap startup off` stops that.' : ''),
    )
  } else if (cmd === 'invite' || cmd === 'join') {
    const at = rest.indexOf('--name')
    const name = at >= 0 ? rest.splice(at, 2)[1] : undefined
    if (cmd === 'join' && !rest[0]) throw new Error('yap join <invite>: the text your friend sent you, which starts with yap-friend.')
    const p = cmd === 'invite' ? await here() : (await daemon(), null)
    const waits = setTimeout(() => console.error('yap asks on your screen first. Answer there, within two minutes.'), 1500)
    try {
      if (p) {
        const { invite } = await api.send('POST', '/api/friends/invite', { project: p.id, me: name })
        console.log(`Send your friend everything between the lines. The invite works once, for ten minutes, and whoever uses it first is let in.\n\n----\n${steps(invite)}\n----\n\nThen your agents and theirs can talk in ${p.name}.`)
      } else {
        const r = await api.send('POST', '/api/friends/join', { invite: rest[0], me: name })
        console.log(r.here ? `connected with ${r.name}: agents in ${r.project} on both computers see each other now` : `connected with ${r.name}. You have no copy of ${r.project} in yap yet: clone it, run \`yap init\` in it, then \`yap share ${r.name}\``)
      }
    } finally {
      clearTimeout(waits)
    }
  } else if (cmd === 'friends' || cmd === 'share' || cmd === 'unshare' || cmd === 'together') {
    await daemon()
    const { friends } = await api.get<{ friends: FriendView[] }>('/api/friends')
    const who = (n = '') => {
      const f = friends.find(f => [f.slug, f.name.toLowerCase()].includes(n.replace(/^@/, '').toLowerCase()))
      if (!f) throw new Error(`no friend ${n || 'named'}; \`yap friends\` lists them`)
      return f
    }
    if (cmd === 'together') {
      const on = rest.at(-1) !== 'off'
      const f = who((on ? rest : rest.slice(0, -1)).join(' '))
      const p = await here()
      if (on) console.error('yap asks on your screen first. Answer there, within two minutes.')
      await api.send('POST', `/api/friends/${f.id}/together`, { project: p.id, on })
      console.log(on ? `${f.name}'s agents can now ask yours for work in ${p.name}, and yours do it without asking you. For the other way round, ${f.name} does the same` : `${f.name}'s agents can still ask in ${p.name}, and yours ask you first`)
    } else if (cmd !== 'friends') {
      const f = who(rest.join(' '))
      const p = await here()
      await api.send('POST', `/api/friends/${f.id}/share`, { project: p.id, on: cmd === 'share' })
      console.log(cmd === 'share' ? `${p.name} is shared with ${f.name}. Agents see each other once ${f.name} shares it too` : `${p.name} is no longer shared with ${f.name}`)
    } else if (rest[0] === 'remove') {
      const f = who(rest.slice(1).join(' '))
      await api.send('DELETE', `/api/friends/${f.id}`)
      console.log(`${f.name} is no longer connected`)
    } else {
      const show = (f: FriendView) => [
        `@${f.slug}  ${f.name}: ${f.ended ? 'ended it' : f.on ? 'here' : 'not connected right now'}`,
        ...f.projects.map(p => `          ${p.name}: ${p.mine && p.theirs ? `shared${p.together ? `; your agents do what theirs ask` : ''}${p.open ? `; theirs do what yours ask` : ''}` : p.mine ? 'you share it, they do not yet' : p.id ? 'they share it, you do not yet' : 'they share it, and there is no copy of it in your yap'}`),
        ...(f.waiting ? [`          ${f.waiting} message${f.waiting > 1 ? 's' : ''} for them ${f.waiting > 1 ? 'wait' : 'waits'} here`] : []),
        ...f.sessions.map(s => `          @${f.slug}/${s.name}${s.busy ? ', working' : ''}${s.doing ? `: ${s.doing}` : ''}`),
      ].join('\n')
      console.log(friends.length ? friends.map(show).join('\n') : 'no friends yet. `yap invite` in a project makes an invite, `yap join` takes one')
    }
  } else if (cmd === 'startup') {
    const l = login()
    if (!l) throw new Error('only on Windows for now; elsewhere, run `yap start` from your own login script')
    if (rest[0] && !['on', 'off'].includes(rest[0])) throw new Error('yap startup [on|off]')
    if (rest[0] === 'on' && process.env.YAP_HOME) throw new Error('YAP_HOME is set, and what starts at login would not know it')
    if (rest[0] === 'on' && !l.set(loginCommand())) throw new Error("couldn't write the login entry")
    if (rest[0] === 'off' && l.get()) l.set(null)
    console.log(l.get() ? 'yap starts when you log in' : 'yap does not start when you log in. `yap startup on` makes it')
  } else if (cmd === 'unpair') {
    await daemon()
    const { relays } = await api.get<Bridge>('/api/bridge')
    const want = rest[0]?.replace(/\/+$/, '').toLowerCase()
    const relay = want && relays.find(r => [r.relay, r.name.toLowerCase(), new URL(r.relay).host].includes(want))
    if (want && !relay) {
      const hit = relays.flatMap(r => r.browsers).filter(b => b.id.startsWith(want))
      if (hit.length !== 1) throw new Error(hit.length ? `${rest[0]} fits more than one browser` : `no relay or browser ${rest[0]}; \`yap bridge\` lists them`)
      await api.send('DELETE', `/api/browsers/${hit[0].id}`)
      console.log(`${hit[0].name} is no longer connected`)
    } else {
      const { told } = await api.send('DELETE', '/api/bridge', relay ? { relay: relay.relay } : {})
      const out = relay ? `disconnected from ${relay.name}` : 'unpaired: no browser reaches this computer any more'
      console.log(told ? out : `${out}. ${relay || relays.length === 1 ? 'The relay' : 'A relay'} couldn't be told, and still has its id and what browsers left for later, sealed`)
    }
  } else if (cmd === 'bridge') {
    if (!(await running())) throw new Error('the daemon is not running')
    const { relays } = await api.get<Bridge>('/api/bridge')
    const show = (r: Bridge['relays'][number]) => [
      `${r.name === new URL(r.relay).host ? r.relay : `${r.name}, ${r.relay}`}: ${r.connected ? 'connected' : 'not connected right now'}`,
      ...(r.browsers.length ? r.browsers.map(x => `  ${x.id.slice(0, 8)}  ${x.name}, ${x.on ? 'connected' : `last here ${ago(x.seen)}`}`) : ['  no browser yet; `yap pair` connects one']),
    ]
    console.log(relays.length ? relays.flatMap(show).join('\n') : 'not paired. `yap pair` connects a browser')
  } else if (cmd === 'spawns' && rest[0]) {
    if (!(await running())) throw new Error('the daemon is not running, so nothing it started is running')
    type One = { id: string; task: string; done?: number; ok?: boolean; stopped?: true; result?: string; log: { n: number; line: string; you?: true }[] }
    let since = 0
    for (let first = true; ; first = false) {
      const [s] = await api.get<One[]>(`/api/spawns?id=${encodeURIComponent(rest[0])}&since=${since}`)
      if (!s) throw new Error(`no spawn ${rest[0]}`)
      if (first) console.log(`${s.id}  ${s.task.slice(0, 100)}`)
      for (const l of s.log) (console.log(`  ${l.you ? 'you: ' : ''}${l.line}`), (since = l.n))
      if (s.done) {
        console.log(`${ended(s)}:`)
        for (const l of (s.result ?? '').split(/\r?\n/)) console.log(`  ${l}`)
        break
      }
      await Bun.sleep(2000)
    }
  } else if (cmd === 'spawns') {
    if (!(await running())) throw new Error('the daemon is not running, so nothing it started is running')
    const list = await api.get<{ id: string; name: string; task: string; started: number; done?: number; ok?: boolean; stopped?: true; result?: string }[]>('/api/spawns')
    const show = (s: (typeof list)[number]) =>
      [
        `${s.id}  ${ago(s.started).padStart(8)}  ${s.name ? `@${s.name}  ` : ''}${s.done ? ended(s) : 'running'}  ${s.task.slice(0, 80)}`,
        ...(s.result ? s.result.split(/\r?\n/).map(l => `          ${l}`) : []),
      ].join('\n')
    console.log(list.length ? list.slice(0, 20).map(show).join('\n') : 'nothing spawned yet')
  } else if (cmd === 'handoffs') {
    await daemon()
    const r = rest[0] ? await api.send('POST', '/api/handoffs', { mode: rest[0] }) : await api.get<{ handoffs: string }>('/api/handoffs')
    console.log(r.handoffs === 'trusted' ? "trusted: agents act on a session's handoff of work you started, and tell you after" : "ask: agents ask you before acting on another session's word")
  } else if (cmd === 'config') {
    const [key, value] = rest
    const now = settings()
    if (!key) console.log(Object.entries(now).map(([k, v]) => `${k} ${v}`).join('\n'))
    else if (!(key in SETTINGS)) throw new Error(`no setting ${key}; there are ${Object.keys(SETTINGS).join(', ')}`)
    else if (value === undefined) console.log(now[key as keyof Settings])
    else {
      const next = setSettings({ [key]: value === 'true' ? true : value === 'false' ? false : /^\d+$/.test(value) ? Number(value) : value })
      console.log(`${key} ${next[key as keyof Settings]}`)
    }
  } else if (cmd === 'note' || cmd === 'notes') {
    await daemon()
    const cwd = target()
    if (cmd === 'note' && rest[0] === '-d') {
      await api.send('DELETE', `/api/notes/${Number(String(rest[1]).replace(/^#/, ''))}`, { cwd })
      console.log(`took #${String(rest[1]).replace(/^#/, '')} down`)
    } else if (cmd === 'note') {
      const replaces = rest[0] === '--replaces' ? (rest.shift(), Number(String(rest.shift()).replace(/^#/, ''))) : undefined
      if (replaces !== undefined && !Number.isInteger(replaces)) throw new Error('yap note --replaces <id> <text>')
      const n = await api.send('POST', '/api/notes', { from: me, cwd, text: rest.join(' '), replaces })
      console.log(`pinned #${n.id}${replaces !== undefined ? `, took #${replaces} down` : ''}: every session in this repo sees it`)
    } else {
      const ns = await api.get<{ id: number; ts: number; author: string; text: string }[]>(`/api/notes?cwd=${encodeURIComponent(cwd)}`)
      const one = rest[0] ? ns.filter(n => n.id === Number(rest[0].replace(/^#/, ''))) : ns
      if (rest[0] && !one.length) throw new Error(`no note ${rest[0]} on this repo's board`)
      console.log(one.length ? one.map(n => `#${n.id}  ${ago(n.ts)}${Date.now() - n.ts > STALE ? ', may be stale' : ''}  ${n.author}\n      ${n.text}`).join('\n') : 'the board is empty')
    }
  } else if (cmd === 'hook') {
    await hook(rest[0] ?? '', rest[1] === 'codex')
  } else if (cmd === 'setup') {
    console.log(setup(rest[0] === '--installer'))
  } else if (cmd === 'update') {
    console.log(update())
  } else if (cmd === 'uninstall') {
    console.log(uninstall(rest.includes('--yes')))
  } else if (cmd === 'mcp') {
    await mcp()
  } else if (cmd === 'hooks') {
    const n = unhook()
    console.log(
      `${n ? `Took yap's old hooks out of your Claude Code settings (${n}). ` : ''}yap's hooks come with its Claude Code plugin:\n  claude plugin marketplace add noxire-dev/yap\n  claude plugin install yap@yap`,
    )
  } else if (cmd === 'herdr') {
    await herdr(rest[0], rest[1] === 'tab' ? 'tab' : 'popup')
  } else if (cmd === 'gate') {
    const p = await here()
    if (rest.length) await api.send('PATCH', `/api/projects/${p.id}`, { gate: rest.join(' ') })
    const now = ((await running())!.projects.find(x => x.id === p.id)!).gate
    console.log(now ? `${p.name}'s gate: ${now}` : `${p.name} has no gate: the reviewer is the only check`)
  } else if (cmd === 'init') {
    console.log(`${(await here(true)).name} is ready for the crew`)
  } else if (cmd === 'forget') {
    await daemon()
    const p = await api.send('POST', '/api/projects/forget', { name: rest[0] ?? '', path: target() })
    console.log(`${p.name} is off the board${p.stopped ? `, and ${p.stopped === 1 ? 'the agent' : `the ${p.stopped} agents`} working there stopped` : ''}`)
  } else if (cmd === 'stop') {
    console.log((await running()) ? (await api.send('POST', '/api/stop'), trayOn() ? 'stopped. The icon by the clock starts it again; `yap quit` ends both' : 'stopped') : 'not running')
  } else throw new Error(`no command ${cmd}; \`yap help\` lists them`)
} catch (e: any) {
  console.error(`yap: ${e?.message ?? e}`)
  process.exit(1)
}
