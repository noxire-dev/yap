import { type Pointer, dlopen, ptr } from 'bun:ffi'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { childEnv } from './env'
import { spawn, which } from './start'

const WIN = process.platform === 'win32'

/** What a thread's worktree runs, as a browser is told. */
export interface Run {
  state: 'starting' | 'running' | 'stopped' | 'failed'
  command: string
  /** Where it answers on this computer, once that is known. */
  url: string | null
  at: number
  /** Why it is as it is, when there is something to say. */
  note: string
}

/** End a process and everything it started, while it still runs. */
export function killTree(p: { pid: number; kill(): void }) {
  // Windows has no signal a parent passes on: killing `cmd` or an npm shim alone leaves what it started.
  if (WIN) spawn(['taskkill', '/T', '/F', '/PID', String(p.pid)], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true })
  else p.kill()
}

// ---- A Windows job: whatever starts in it stays in it, orphans too, and it all ends when the last handle to it is
// gone. That is when we say so, or when yap ends, however it ends.

function kernel() {
  return dlopen('kernel32.dll', {
    CreateJobObjectW: { args: ['ptr', 'ptr'], returns: 'u64' },
    SetInformationJobObject: { args: ['u64', 'i32', 'ptr', 'u32'], returns: 'i32' },
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'u64' },
    AssignProcessToJobObject: { args: ['u64', 'u64'], returns: 'i32' },
    TerminateJobObject: { args: ['u64', 'u32'], returns: 'i32' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
  }).symbols
}
let k32: ReturnType<typeof kernel> | null | undefined

/** Puts the process in a job of its own and returns what ends it, or null where that can't be done. */
function jobOf(pid: number): (() => void) | null {
  if (!WIN) return null
  try {
    const k = (k32 ??= kernel())
    const job = k.CreateJobObjectW(null as unknown as Pointer, null as unknown as Pointer)
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on 64 bits, with LimitFlags = KILL_ON_JOB_CLOSE.
    const info = new Uint8Array(144)
    new DataView(info.buffer).setUint32(16, 0x2000, true)
    const process = k.OpenProcess(0x0101, 0, pid) // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    const held = !!job && !!process && !!k.SetInformationJobObject(job, 9, ptr(info), info.length) && !!k.AssignProcessToJobObject(job, process)
    if (process) k.CloseHandle(process)
    if (!held) {
      if (job) k.CloseHandle(job)
      return null
    }
    let open = true
    return () => {
      if (!open) return
      open = false
      k.TerminateJobObject(job, 1)
      k.CloseHandle(job)
    }
  } catch {
    k32 = null
    return null
  }
}

// ---- A shell command, held by its whole tree

/** Groups still running, for the yap that ends before they do. Windows ends a job by itself. */
const groups = new Set<number>()
if (!WIN)
  process.on('exit', () => {
    for (const g of groups) signal(g, 'SIGKILL')
  })
function signal(group: number, s: 'SIGTERM' | 'SIGKILL') {
  try {
    process.kill(-group, s)
  } catch {} // gone
}

/** Runs a command the person set for the project. Nothing it starts outlives it, or `end()`. */
export function shell(command: string, cwd: string, env: Record<string, string>, hear: (text: string) => void) {
  // As the gate does it: cmd parses its own line, so it is handed over verbatim inside the quotes /s strips.
  const p = spawn(WIN ? ['cmd', '/d', '/s', '/c', `"${command}"`] : ['sh', '-c', command], {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
    windowsVerbatimArguments: true,
    detached: !WIN,
    env: { ...childEnv(), YAP_AGENT: '1', ...env },
  })
  // ponytail: cmd could start something in the instant before this line; a process created suspended would close it.
  const endJob = jobOf(p.pid)
  if (!WIN) groups.add(p.pid)
  const pump = async (s: ReadableStream<Uint8Array>) => {
    const dec = new TextDecoder()
    for await (const c of s) hear(dec.decode(c, { stream: true }))
  }
  const read = Promise.all([pump(p.stdout), pump(p.stderr)])
  const sweep = () => {
    if (endJob) endJob()
    else if (WIN) killTree(p)
    else signal(p.pid, 'SIGKILL')
  }
  const done = p.exited.then(async code => {
    sweep() // what it left behind goes with it, which also closes its output
    groups.delete(p.pid)
    await Promise.race([read, Bun.sleep(2000)])
    return code
  })
  return {
    done,
    end() {
      if (WIN) return sweep()
      signal(p.pid, 'SIGTERM')
      const hard = setTimeout(sweep, 3000)
      void done.then(() => clearTimeout(hard))
    },
  }
}

/** A port nothing listens on right now. */
export function freePort() {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = s
  s.stop(true)
  return port
}

/** Whether something answers there, on either of the addresses localhost can mean. */
function answers(port: number) {
  const one = (host: string) =>
    new Promise<boolean>(r => {
      const s = connect({ host, port, timeout: 1000 })
      const say = (up: boolean) => (s.destroy(), r(up))
      s.on('connect', () => say(true)).on('error', () => say(false)).on('timeout', () => say(false))
    })
  return Promise.all([one('127.0.0.1'), one('::1')]).then(up => up.includes(true))
}

const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')

/** The first address on this computer a line names, as a browser opens it. */
export function urlIn(line: string) {
  const m = plain(line).match(/\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:\/[^\s"'<>`)\]]*)?/i)
  return m ? m[0].replace(/[.,;:]+$/, '').replace(/0\.0\.0\.0|\[::1?\]/, 'localhost') : null
}

/** How many lines of a run's output are kept. */
const KEPT = 500
const LINE = 2000

interface App {
  run: Run
  lines: { n: number; text: string }[]
  n: number
  sh: ReturnType<typeof shell> | null
  /** A person stopped it, so its end is not a failure. */
  stopping: boolean
}

/** The apps running in threads' worktrees, one each. */
export class Runs {
  private apps = new Map<string, App>()

  constructor(
    private changed: (id: string) => void = () => {},
    /** How often a starting app's port is tried, and how long until one that never says an address counts as running. */
    private every = 300,
    private quiet = 60_000,
  ) {}

  get(id: string): Run | null {
    return this.apps.get(id)?.run ?? null
  }

  log(id: string, after = 0) {
    const app = this.apps.get(id)
    // Lines count from 1 in every run: past the last one is where a page got to in the run before.
    return { lines: app ? (after > app.n ? [...app.lines] : app.lines.filter(l => l.n > after)) : [] }
  }

  /** Starts it, or says how the one running does. */
  start(id: string, dir: string, command: string, env: Record<string, string> = {}): Run {
    const had = this.apps.get(id)
    if (had?.sh) return had.run
    const port = freePort()
    const app: App = { run: { state: 'starting', command, url: null, at: Math.max(Date.now(), (had?.run.at ?? 0) + 1), note: '' }, lines: [], n: 0, sh: null, stopping: false }
    const add = (text: string) => {
      text = plain(text).replace(/\r+$/, '')
      app.lines.push({ n: ++app.n, text: text.slice(text.lastIndexOf('\r') + 1).slice(0, LINE) })
      if (app.lines.length > KEPT) app.lines.shift()
    }
    const up = (url: string | null, note = '') => {
      if (!app.sh || app.stopping || app.run.url) return
      app.run = { ...app.run, state: 'running', url, note }
      this.changed(id)
    }
    let rest = ''
    app.sh = shell(command, dir, { BROWSER: 'none', ...env, PORT: String(port) }, text => {
      const lines = (rest + text).split('\n')
      rest = lines.pop()!.slice(-LINE)
      for (const l of lines) {
        add(l)
        const url = app.run.url ? null : urlIn(l)
        if (url) up(url)
      }
      if (lines.length) this.changed(id)
    })
    this.apps.set(id, app)
    void app.sh.done.then(code => {
      if (rest) add(rest)
      app.sh = null
      const failed = !app.stopping && code !== 0
      app.run = { ...app.run, state: failed ? 'failed' : 'stopped', url: null, note: app.stopping ? '' : failed ? `It ended with code ${code}.` : 'It ended by itself.' }
      this.changed(id)
    })
    void (async () => {
      while (app.sh && !app.run.url) {
        if (await answers(port)) up(`http://localhost:${port}`)
        else if (app.run.state === 'starting' && Date.now() - app.run.at > this.quiet) up(null, 'It runs, but has not said where to open it.')
        await Bun.sleep(this.every)
      }
    })()
    this.changed(id)
    return app.run
  }

  /** Ends it with everything it started, and answers once it is gone. */
  async stop(id: string): Promise<Run | null> {
    const app = this.apps.get(id)
    if (app?.sh) {
      app.stopping = true
      app.sh.end()
      await app.sh.done
    }
    return this.get(id)
  }

  async drop(id: string) {
    await this.stop(id)
    this.apps.delete(id)
  }
}

const SETUP_TIMEOUT = 15 * 60_000

/** A command that ends: what it said is kept in `file`, and `tail` is its last lines. */
export async function once(command: string, dir: string, env: Record<string, string>, file: string, stop?: AbortSignal) {
  let out = ''
  const sh = shell(command, dir, env, text => (out = (out + text).slice(-1_000_000)))
  const until = AbortSignal.any([AbortSignal.timeout(SETUP_TIMEOUT), ...(stop ? [stop] : [])])
  const end = () => sh.end()
  if (until.aborted) end()
  until.addEventListener('abort', end)
  const code = await sh.done
  until.removeEventListener('abort', end)
  const why = stop?.aborted ? 'stopped' : until.aborted ? 'stopped after 15 minutes' : code ? `it ended with code ${code}` : ''
  out = plain(out).replace(/\r\n/g, '\n').trim()
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${command}\n\n${out}\n${why ? `\n(${why})\n` : ''}`)
  } catch (e) {
    console.error('the setup output could not be kept:', e)
  }
  const tail = out.split('\n').slice(-20).map(l => l.slice(l.lastIndexOf('\r', l.length - 2) + 1).slice(0, 300)).join('\n')
  return { ok: !why, tail: [tail, why && `(${why})`].filter(Boolean).join('\n') }
}

/** Opens a folder in the code editor this computer has. */
export function openEditor(dir: string) {
  for (const [name, exe] of [['code', 'Code.exe'], ['cursor', 'Cursor.exe'], ['windsurf', 'Windsurf.exe'], ['zed', 'Zed.exe']]) {
    const found = which(name)
    if (!found) continue
    // The .cmd on the path is a console script beside the app itself.
    const app = [join(dirname(found), '..', exe), join(dirname(found), '..', '..', '..', exe)].find(existsSync)
    spawn([WIN && app ? app : found, dir], { stdio: ['ignore', 'ignore', 'ignore'], detached: true }).unref()
    return
  }
  throw Object.assign(new Error('No code editor was found on that computer: VS Code, Cursor, Windsurf or Zed.'), { status: 409 })
}
