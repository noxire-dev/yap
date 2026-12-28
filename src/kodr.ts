// Kodr's side of yap (kodr-plugin.toml). `bun src/kodr.ts` is the service: it wakes an idle Kodr thread when a
// message is queued for it, and publishes what Kodr shows (a status line, and each thread's yap name) in
// KODR_PLUGIN_UI_DIR. `sessions <dir>` prints who is in that repo. Kodr puts a `kodr` that reaches the
// running app first on PATH.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type Message, type Peer, wakePrompt, YapLocal, prove } from '../sdk/local'
import { label, threadChips } from './kodrChips'
import { own, spawn } from './start'

// Every thread status but a running one: a busy thread hears the message from its next hook instead.
const SETTLED = new Set(['idle', 'completed', 'failed', 'cancelled', 'interrupted'])
const REFRESH_MS = 30_000

async function kodr(args: string[]) {
  const p = spawn(['kodr', ...args], { stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(p.stdout).text()
  return { ok: (await p.exited) === 0, out }
}

// Under `kodr host` the server's thread list arrives on stdin, one shell item per line, so a
// session's thread is a lookup instead of a `kodr thread show` per session.
const fed = process.env.KODR_EVENTS === 'stdin'
const fedStatus = new Map<string, string>()
let onThreadsChanged = () => {}
if (fed) {
  let pending = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    pending += chunk
    for (let i = pending.indexOf('\n'); i >= 0; i = pending.indexOf('\n')) {
      const item = JSON.parse(pending.slice(0, i))
      pending = pending.slice(i + 1)
      // A snapshot with resolved roots is a projects-only enrichment, not the whole thread list.
      if (item.kind === 'snapshot' && item.resolvedRepositoryIdentityRoots !== undefined) continue
      if (item.kind === 'snapshot') {
        fedStatus.clear()
        for (const t of item.snapshot.threads) fedStatus.set(t.id, t.status)
      } else if (item.kind === 'thread.updated' && item.location === 'active') fedStatus.set(item.thread.id, item.thread.status)
      else if (item.kind === 'thread.updated') fedStatus.delete(item.thread.id)
      else if (item.kind === 'thread.removed') fedStatus.delete(item.threadId)
      else continue
      onThreadsChanged()
    }
  })
  // The host closes the feed when it stops; leave with it.
  process.stdin.on('end', () => process.exit(0))
}

/** null when the session is not a Kodr thread: a terminal Claude Code, a Herdr pane, a spawn. */
async function threadStatus(id: string): Promise<string | null> {
  if (fed) return fedStatus.get(id) ?? null
  const r = await kodr(['thread', 'show', id, '--json', '--messages', '0'])
  if (!r.ok) return null
  try {
    return JSON.parse(r.out).thread?.status ?? null
  } catch {
    return null
  }
}

const uiDir = process.env.KODR_PLUGIN_UI_DIR
const publish = (file: string, value: unknown) =>
  uiDir ? Bun.write(join(uiDir, file), JSON.stringify(value)) : Promise.resolve(0)

const start = () => spawn(own('cli.ts', 'start')).exited
const yap = await YapLocal.connect({ start }).catch(async e => {
  await publish('status.json', { text: 'the yap daemon did not start', tone: 'error' })
  throw e
})

if (process.argv[2] === 'sessions') {
  const peers = await yap.sessions(process.argv[3] || process.cwd())
  console.log(
    peers.length
      ? peers
          .map(p => {
            const recent = p.files.slice(-3).map(f => f.split('/').at(-1)).join(', ')
            return `${label(p)}${p.files.length ? `  edited ${p.files.length}: ${recent}` : ''}`
          })
          .join('\n')
      : 'Nobody is in this repo.',
  )
  process.exit(0)
}

// The daemon's own list, every repo at once; the SDK only asks one repo at a time.
const yapHome = process.env.YAP_HOME ?? join(homedir(), '.yap')
const yapUrl = `http://127.0.0.1:${process.env.YAP_PORT ?? 4170}`
async function allSessions(): Promise<Peer[]> {
  const token = readFileSync(join(yapHome, 'token'), 'utf8').trim()
  await prove(yapUrl, token)
  const r = await fetch(`${yapUrl}/api/sessions`, { headers: { 'x-yap-token': token } })
  if (!r.ok) throw new Error(String(r.status))
  return r.json()
}

// The last message each thread received, shown on it for a while: a busy agent reads it silently.
const mail = new Map<string, Message>()
const isThread = new Map<string, Promise<boolean>>()
const kodrThread = (id: string) => {
  if (fed) return Promise.resolve(fedStatus.has(id))
  if (!isThread.has(id)) isThread.set(id, threadStatus(id).then(s => s !== null))
  return isThread.get(id)!
}

async function refresh() {
  let sessions: Peer[]
  try {
    sessions = await allSessions()
  } catch {
    await publish('status.json', { text: 'the yap daemon is not answering', tone: 'error' })
    return
  }
  const threads: Record<string, ReturnType<typeof threadChips>> = {}
  for (const s of sessions) {
    if (!(await kodrThread(s.id))) continue
    threads[s.id] = threadChips(s, sessions, mail.get(s.id), Date.now())
  }
  const mine = Object.keys(threads).length
  await publish('threads.json', threads)
  await publish('status.json', {
    text: `connected: ${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}${mine ? `, ${mine} of them Kodr threads` : ''}`,
    tone: 'ok',
  })
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined
const soon = () => {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(refresh, 500)
}
onThreadsChanged = soon
// Kodr killed outright leaves this running on Windows; leave with it.
const kodrPid = Number(process.env.KODR_PID)
const kodrAlive = () => {
  try {
    process.kill(kodrPid, 0)
    return true
  } catch {
    return false
  }
}
setInterval(() => {
  if (kodrPid && !kodrAlive()) process.exit(0)
  void refresh()
}, REFRESH_MS)
await refresh()

const waking = new Set<string>()
yap.watch(
  undefined,
  async e => {
    if (e.type === 'join' || e.type === 'leave' || e.type === 'edited') return soon()
    if (e.type !== 'message') return
    // A conflict is yap's finding, not someone asking: its chip comes from `sessions`, and it is read next turn.
    if (e.kind === 'conflict') return soon()
    mail.set(e.session, e)
    soon()
    if (waking.has(e.session)) return
    waking.add(e.session)
    try {
      const status = await threadStatus(e.session)
      if (status !== null && SETTLED.has(status)) await kodr(['thread', 'send', e.session, wakePrompt(e)])
    } finally {
      waking.delete(e.session)
    }
  },
  { onOpen: soon },
)
