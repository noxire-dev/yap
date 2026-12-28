import { DurableObject } from 'cloudflare:workers'

/**
 * YAP's relay (docs/yap.md, "Remote"). A computer running yap dials out and holds one WebSocket open; each browser
 * paired with it holds one too, and the relay carries sealed frames between them. It cannot read them: the keys are
 * made between browser and computer from a secret it is never told. One Durable Object per computer. It keeps hashes
 * of the computer's secret, the pairing code and the browsers' tokens, and starts held for a computer that is away.
 *
 *   POST   /pair                         a computer asks for an id, a secret and a pairing code
 *   POST   /code      {device}           one it knows asks, with its secret, for a code for one more browser
 *   POST   /claim     {v: 2, device, code}   a browser trades the code for an id and a token, once, within ten minutes
 *   GET    /connect?v=2&device=          the computer's WebSocket, with its secret
 *   GET    /line?device=                 a browser's WebSocket, its token in the subprotocols
 *   PUT    /d/<device>/held/<id>         a browser leaves a sealed start; GET /held lists its own, DELETE cancels one
 *   GET    /d/<device>/held              the computer lists them all, reads each (?browser=) and deletes it when done
 *   DELETE /d/<device>                   the computer unpairs: every browser goes with it
 *   GET    /                             what this is: { protocol, version }
 *
 * Any origin may call it: auth is a token the page was given, never a cookie.
 */

interface Env {
  DEVICE: DurableObjectNamespace<Device>
  /** How often one address may ask: for a new computer, with a code, and at all. */
  PAIRS: RateLimit
  CLAIMS: RateLimit
  CALLS: RateLimit
  /** QUIET and UNUSED, for the check. */
  QUIET?: string
  UNUSED?: string
}

const PAIRING = 10 * 60_000
/**
 * Wrong codes before the code is burned. One of four thousand million, so a thousand find nothing, and few would let
 * anybody who knows a computer's id spoil every code it makes. Found, it is still no use without the link's secret.
 */
const TRIES = 1000
/** A computer that was given an id and never came is forgotten. */
const UNUSED = 24 * 60 * 60_000
/** Browsers of one computer. */
const BROWSERS = 100
/** The computer says `ping` every 20 s (BEAT in src/bridge.ts). One quiet for two and a half of those is gone. */
const QUIET = 50_000
/** Held starts: how long, how many from one browser and for one computer, and how big. */
const HOLD = 24 * 60 * 60_000
const HELD = 20
const HELD_ALL = 100
const HELD_BYTES = 1024 * 1024
/** Close codes a browser reads: it was removed, or its line broke and it should dial again. */
const REMOVED = 4401
const BROKEN = 4400

const hexed = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map(b => b.toString(16).padStart(2, '0')).join('')
const random = (bytes: number) => hexed(crypto.getRandomValues(new Uint8Array(bytes)))
const hash = async (s: string) => hexed(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
const bearer = (req: Request) => req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
const fail = (status: number, error: string) => Response.json({ error }, { status })
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS', 'access-control-max-age': '86400' }

/** What a socket is, kept with it while this object sleeps. `id` is the browser's; a computer has none. */
interface Who {
  conn: string
  id?: string
  at: number
}
const about = (ws: WebSocket) => ws.deserializeAttachment() as Who
const tell = (ws: WebSocket | undefined, message: object | ArrayBuffer | Uint8Array) => {
  try {
    ws?.send(message instanceof ArrayBuffer || message instanceof Uint8Array ? message : JSON.stringify(message))
  } catch {
    // It is closing; its close says the rest.
  }
}

export class Device extends DurableObject<Env> {
  private quiet: number
  /** A computer paired under this id once. Anyone may ask about any id, and only pairing stores something. */
  private made = false

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.quiet = Number(env.QUIET) || QUIET
    // Answered by the runtime, so a heartbeat never wakes this object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    ctx.blockConcurrencyWhile(async () => {
      if (ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'kv'").toArray().length) this.make()
    })
  }

  private make() {
    const sql = this.ctx.storage.sql
    sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)')
    // Tokens from before the line was encrypted: those browsers have no key, and pair again.
    sql.exec('DROP TABLE IF EXISTS token')
    sql.exec('CREATE TABLE IF NOT EXISTS browser (hash TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, at INTEGER NOT NULL)')
    sql.exec('CREATE TABLE IF NOT EXISTS held (n INTEGER PRIMARY KEY AUTOINCREMENT, browser TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL, taken INTEGER NOT NULL DEFAULT 0, blob BLOB NOT NULL, UNIQUE (browser, id))')
    this.made = true
  }

  private get(k: string) {
    if (!this.made) return ''
    return this.ctx.storage.sql.exec<{ v: string }>('SELECT v FROM kv WHERE k = ?', k).toArray()[0]?.v ?? ''
  }

  private set(k: string, v: string) {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', k, v)
  }

  // Everything below hashes first and then reads and writes without waiting: two requests with one code must not both
  // find it good.

  async pair(secret: string, code: string) {
    const [s, c] = [await hash(secret), await hash(code)]
    if (this.get('secret')) throw new Error('taken')
    this.make()
    this.set('secret', s)
    this.set('unused', '1')
    this.offer(c)
    await this.ctx.storage.setAlarm(Date.now() + (Number(this.env.UNUSED) || UNUSED))
  }

  private offer(hashed: string) {
    this.set('code', hashed)
    this.set('expires', String(Date.now() + PAIRING))
    this.set('tries', '0')
  }

  /** A code for one more browser; the ones there are keep working. */
  async another(secret: string, code: string) {
    const [s, c] = [await hash(secret), await hash(code)]
    if (!this.get('secret') || s !== this.get('secret')) return false
    this.offer(c)
    return true
  }

  /** The code works once, and only within TRIES guesses. Without the computer there is nobody to pair with, so it is not spent. */
  async claim(code: string): Promise<{ id: string; token: string } | number> {
    const [c, id, token] = [await hash(code), random(8), random(32)]
    const t = await hash(token)
    const want = this.get('code')
    if (!want) return 403
    if (want !== c || Date.now() >= Number(this.get('expires'))) {
      const tries = Number(this.get('tries')) + 1
      this.set('tries', String(tries))
      if (tries >= TRIES) this.set('code', '')
      return 403
    }
    if (!this.computer()) return 503
    if (this.ctx.storage.sql.exec<{ n: number }>('SELECT COUNT(*) n FROM browser').one().n >= BROWSERS) return 429
    this.set('code', '')
    this.ctx.storage.sql.exec('INSERT INTO browser (hash, id, at) VALUES (?, ?, ?)', t, id, Date.now())
    return { id, token }
  }

  /**
   * The computer's socket. A reconnect replaces the one before it, which, dead in its sleep, may never close: the last
   * to connect is the one, and only while it is open and its heartbeat goes on.
   */
  private computer() {
    const ws = this.last()
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    const beat = Math.max(about(ws).at, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0)
    if (Date.now() - beat < this.quiet) return ws
    // Given up for good, so nobody is told it is away and then finds it answering: if it lives, it dials again.
    this.away()
    ws.close(1000, 'quiet')
  }

  private last(): WebSocket | undefined {
    const conn = this.get('computer')
    return conn ? this.ctx.getWebSockets(`c:${conn}`)[0] : undefined
  }

  private browsers() {
    return this.ctx.getWebSockets('browser').filter(ws => ws.readyState === WebSocket.OPEN)
  }

  /** The computer is gone. Its browsers hear it now. */
  private away() {
    this.set('computer', '')
    for (const b of this.browsers()) tell(b, { k: 'computer', on: false })
  }

  private remove(id: string) {
    this.ctx.storage.sql.exec('DELETE FROM browser WHERE id = ?', id)
    this.ctx.storage.sql.exec('DELETE FROM held WHERE browser = ?', id)
    for (const b of this.browsers()) if (about(b).id === id) b.close(REMOVED, 'removed')
  }

  /** Look again when the computer could have gone quiet with a browser watching, or a held start runs out. */
  private async schedule() {
    const until = this.ctx.storage.sql.exec<{ t: number | null }>('SELECT MIN(until) t FROM held').one().t
    const next = Math.min(this.get('computer') && this.browsers().length ? Date.now() + this.quiet : Infinity, until ?? Infinity)
    const set = await this.ctx.storage.getAlarm()
    if (next !== Infinity && (set === null || next < set)) await this.ctx.storage.setAlarm(next)
  }

  /** Everything here goes, and what it took to keep. */
  private async forget() {
    this.made = false
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }

  async alarm() {
    if (!this.made) return
    // Only ever set by a pairing, and gone at the first connection: one from before this has none and is kept.
    if (this.get('unused')) return this.forget()
    this.computer()
    this.ctx.storage.sql.exec('DELETE FROM held WHERE until <= ?', Date.now())
    await this.schedule()
  }

  private accept(tags: string[], who: Who, protocol?: string) {
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, tags)
    server.serializeAttachment(who)
    return { server, res: new Response(null, { status: 101, webSocket: client, ...(protocol ? { headers: { 'sec-websocket-protocol': protocol } } : {}) }) }
  }

  async fetch(req: Request) {
    const url = new URL(req.url)
    if (url.pathname === '/line') return this.browser(req)

    const h = await hash(bearer(req))
    const secret = this.get('secret')
    if (!secret) return fail(404, 'no such computer')
    const computer = h === secret

    if (url.pathname === '/connect') {
      if (!computer) return fail(401, 'wrong secret')
      const old = this.ctx.getWebSockets('computer')
      const conn = random(8)
      this.set('computer', conn)
      this.set('unused', '')
      for (const ws of old) ws.close(1000, 'replaced')
      const { server, res } = this.accept(['computer', `c:${conn}`], { conn, at: Date.now() })
      // Who is there first, then the browsers are told: each says hello, and the computer knows whose hello it is.
      const browsers = this.browsers()
      for (const b of browsers) tell(server, { k: 'open', conn: about(b).conn, id: about(b).id })
      tell(server, { k: 'held' })
      for (const b of browsers) tell(b, { k: 'computer', on: true })
      await this.schedule()
      return res
    }

    if (req.method === 'DELETE' && url.pathname.split('/').length === 3) {
      if (!computer) return fail(401, 'wrong secret')
      for (const ws of this.ctx.getWebSockets()) ws.close(REMOVED, 'unpaired')
      await this.forget()
      return Response.json({})
    }

    const id = this.ctx.storage.sql.exec<{ id: string }>('SELECT id FROM browser WHERE hash = ?', h).toArray()[0]?.id
    if (!computer && !id) return fail(401, 'not paired with this computer')
    return this.held(req, url, computer ? null : id!)
  }

  /** A browser's socket. One that may not connect is told so on it: a page never sees the status of a refused upgrade. */
  private async browser(req: Request) {
    if (!this.made) return turnedAway()
    const offered = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map(s => s.trim())
    const t = await hash(offered.find(p => p.startsWith('yap.t.'))?.slice(6) ?? '')
    const id = this.ctx.storage.sql.exec<{ id: string }>('SELECT id FROM browser WHERE hash = ?', t).toArray()[0]?.id
    if (!id) return turnedAway()
    const conn = random(8)
    const { server, res } = this.accept(['browser', `c:${conn}`], { conn, id, at: Date.now() }, 'yap.2')
    const computer = this.computer()
    tell(computer, { k: 'open', conn, id })
    tell(server, { k: 'computer', on: !!computer })
    await this.schedule()
    return res
  }

  /** Sealed starts for a computer that is away. `mine` is the browser asking, null the computer. */
  private async held(req: Request, url: URL, mine: string | null) {
    const sql = this.ctx.storage.sql
    const id = url.pathname.split('/')[4] ?? ''
    const now = Date.now()
    if (!id) {
      if (req.method !== 'GET') return fail(404, 'not found')
      sql.exec('DELETE FROM held WHERE until <= ?', now)
      return Response.json(
        mine === null
          ? sql.exec('SELECT browser, id, at, until FROM held ORDER BY n').toArray()
          : sql.exec('SELECT id, at, until FROM held WHERE browser = ? AND taken = 0 ORDER BY n', mine).toArray(),
      )
    }
    if (!/^[\w-]{8,64}$/.test(id)) return fail(400, 'not an id')
    const browser = mine ?? url.searchParams.get('browser') ?? ''
    if (mine !== null && req.method === 'PUT') {
      const blob = await read(req, HELD_BYTES + 1024)
      if (!blob) return fail(413, 'too big to keep for later: 1 MB at most')
      sql.exec('DELETE FROM held WHERE until <= ?', now)
      // The same start again, its answer lost: it is here already.
      const had = sql.exec<{ until: number }>('SELECT until FROM held WHERE browser = ? AND id = ?', mine, id).toArray()[0]
      if (had) return Response.json({ id, until: had.until })
      if (sql.exec<{ n: number }>('SELECT COUNT(*) n FROM held WHERE browser = ?', mine).one().n >= HELD) return fail(429, `${HELD} of yours are waiting for this computer already`)
      if (sql.exec<{ n: number }>('SELECT COUNT(*) n FROM held').one().n >= HELD_ALL) return fail(429, `${HELD_ALL} are waiting for this computer already`)
      sql.exec('INSERT INTO held (browser, id, at, until, blob) VALUES (?, ?, ?, ?, ?)', mine, id, now, now + HOLD, blob)
      tell(this.computer(), { k: 'held' })
      await this.schedule()
      return Response.json({ id, until: now + HOLD })
    }
    const row = sql.exec<{ taken: number; blob: ArrayBuffer }>('SELECT taken, blob FROM held WHERE browser = ? AND id = ?', browser, id).toArray()[0]
    if (!row) return fail(404, 'nothing is held under that id')
    if (req.method === 'GET' && mine === null) {
      sql.exec('UPDATE held SET taken = 1 WHERE browser = ? AND id = ?', browser, id)
      return new Response(row.blob)
    }
    if (req.method !== 'DELETE') return fail(404, 'not found')
    if (mine !== null && row.taken) return fail(409, 'the computer has it already')
    sql.exec('DELETE FROM held WHERE browser = ? AND id = ?', browser, id)
    return Response.json({})
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const from = about(ws)
    if (from.id) {
      // A browser's sealed frame, for the computer: which socket it came on goes in front.
      if (typeof message === 'string') return
      const out = new Uint8Array(8 + message.byteLength)
      for (let i = 0; i < 8; i++) out[i] = parseInt(from.conn.slice(i * 2, i * 2 + 2), 16)
      out.set(new Uint8Array(message), 8)
      return tell(this.computer(), out)
    }
    // One that was replaced has nothing to say.
    if (from.conn !== this.get('computer')) return
    if (typeof message !== 'string') {
      if (message.byteLength < 8) return
      return tell(this.ctx.getWebSockets(`c:${hexed(message.slice(0, 8))}`)[0], message.slice(8))
    }
    let m: { k?: string; conn?: string; id?: string }
    try {
      m = JSON.parse(message)
    } catch {
      return
    }
    if (m.k === 'revoke' && m.id) this.remove(String(m.id))
    if (m.k === 'end' && m.conn) for (const b of this.ctx.getWebSockets(`c:${m.conn}`)) if (about(b).id) b.close(BROKEN, 'the line broke')
  }

  webSocketClose(ws: WebSocket) {
    const from = about(ws)
    if (from.id) tell(this.computer(), { k: 'close', conn: from.conn })
    else if (from.conn === this.get('computer')) this.away()
  }

  webSocketError(ws: WebSocket) {
    this.webSocketClose(ws)
  }
}

/** The body, or null once it is more than `most`: a caller can say any content-length it likes. */
async function read(req: Request, most: number) {
  if (Number(req.headers.get('content-length')) > most) return null
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of (req.body ?? []) as AsyncIterable<Uint8Array>) {
    if ((size += part.length) > most) return null
    parts.push(part)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) (out.set(p, at), (at += p.length))
  return out
}

const turnedAway = () => {
  const [client, server] = Object.values(new WebSocketPair())
  server.accept()
  server.close(REMOVED, 'not paired with this computer')
  return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': 'yap.2' } })
}

export default {
  async fetch(req: Request, env: Env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
    const res = await route(req, env)
    // A WebSocket upgrade goes back as it is; everything else carries CORS.
    if (res.status === 101) return res
    const out = new Response(res.body, res)
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v)
    return out
  },
}

const DEVICE = /^[0-9a-f]{16}$/

/** The JSON of a small call, {} for anything else. */
async function small(req: Request) {
  const body = await read(req, 4096)
  try {
    return (body && JSON.parse(new TextDecoder().decode(body))) || {}
  } catch {
    return {}
  }
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url)
  const parts = url.pathname.split('/').filter(Boolean)

  // Cloudflare says who asks; a caller can't.
  const from = { key: req.headers.get('cf-connecting-ip') ?? '' }
  const many = () => fail(429, 'too many requests: try again in a minute')
  if (!(await env.CALLS.limit(from)).success) return many()

  if (req.method === 'POST' && url.pathname === '/pair') {
    if (!(await env.PAIRS.limit(from)).success) return many()
    const device = random(8)
    const secret = random(32)
    const code = random(4)
    await env.DEVICE.getByName(device).pair(secret, code)
    return Response.json({ device, secret, code })
  }

  if (req.method === 'POST' && url.pathname === '/code') {
    const b = (await small(req)) as { device?: string }
    if (!DEVICE.test(b?.device ?? '')) return fail(400, 'no such computer')
    const code = random(4)
    return (await env.DEVICE.getByName(b.device!).another(bearer(req), code)) ? Response.json({ code }) : fail(401, 'wrong secret')
  }

  if (req.method === 'POST' && url.pathname === '/claim') {
    if (!(await env.CLAIMS.limit(from)).success) return many()
    const b = (await small(req)) as { v?: number; device?: string; code?: string }
    // Said before the code is looked at, so a page from before the line was encrypted does not spend it.
    if (b?.v !== 2) return fail(410, 'this page speaks an older yap: reload it')
    if (!DEVICE.test(b.device ?? '')) return fail(400, 'no such computer')
    const got = await env.DEVICE.getByName(b.device!).claim(String(b.code ?? ''))
    if (typeof got === 'number') return got === 503 ? fail(503, 'the computer is not connected right now') : fail(403, 'wrong or expired code')
    return Response.json(got)
  }

  if (url.pathname === '/connect' || url.pathname === '/line') {
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return fail(426, 'a WebSocket, please')
    const device = url.searchParams.get('device') ?? ''
    if (!DEVICE.test(device)) return fail(400, 'no such computer')
    if (url.pathname === '/connect' && url.searchParams.get('v') !== '2') return fail(426, 'this yap is too old for the relay: update it')
    return env.DEVICE.getByName(device).fetch(req)
  }

  if (parts[0] === 'd' && DEVICE.test(parts[1] ?? '')) {
    if ((parts.length === 2 && req.method === 'DELETE') || (parts[2] === 'held' && parts.length <= 4)) return env.DEVICE.getByName(parts[1]).fetch(req)
    // Calls used to come here in the clear.
    if (req.method === 'POST' && parts.length === 3) return fail(410, 'this browser was connected before the line was encrypted: run `yap pair` and connect it again')
  }

  if (req.method === 'GET' && url.pathname === '/') return Response.json({ protocol: 'yap', version: 2 })

  return fail(404, 'not found')
}
