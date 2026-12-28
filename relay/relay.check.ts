// The relay in workerd, with the computer's real Links on one end and the real web client on the other: `bun run check`,
// about 20 s. What an attacker who owns the relay can try is in src/line.check.ts.
import assert from 'node:assert/strict'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Yap, YapError } from '../sdk/remote'
import { Links } from '../src/bridge'
import { SqliteStore } from '../src/store'

const port = Number(process.env.RELAY_PORT ?? 8791)
const relay = `http://127.0.0.1:${port}`
const state = mkdtempSync(join(tmpdir(), 'yap-relay-'))
// The computer's clock runs ten times as fast here, and so does the relay's patience with it.
const FAST = 10
const dev = Bun.spawn(['bun', 'x', 'wrangler', 'dev', '-c', 'wrangler.rinai.jsonc', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state, '--var', `QUIET:${50_000 / FAST}`, '--var', 'UNUSED:9000', '--show-interactive-dev-session=false'], {
  cwd: import.meta.dir, stdout: 'ignore', stderr: 'ignore', stdin: 'ignore', windowsHide: true,
})
const until = async (what: string, ok: () => unknown) => {
  for (let i = 0; i < 300; i++) {
    if (await ok()) return
    await Bun.sleep(100)
  }
  throw new Error(`never: ${what}`)
}
const ask = async (method: string, path: string, token = '', body?: object) => {
  const r = await fetch(`${relay}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: (await r.json()) as any }
}
const says = (status: number) => (e: any) => e instanceof YapError && e.status === status

const ran: [string, any][] = []
let hang = false
const file = { text: null as string | null }
const store = new SqliteStore(new Database(':memory:'))
const computer = () =>
  new Links({
    file: { load: () => file.text, save: t => (file.text = t) },
    store,
    name: 'desk',
    vouch: async () => {},
    answer: async (verb, body: any) => {
      ran.push([verb, body])
      return hang ? new Promise(() => {}) : verb === 'chat.diff' ? { patch: 'é'.repeat(450_000) } : verb === 'sessions' || verb === 'chats' ? [] : { verb, size: body?.text?.length }
    },
    later: (fn, ms) => void setTimeout(fn, ms / FAST),
  })
let links = computer()

try {
  await until('the relay is up', () => fetch(relay).then(r => r.ok, () => false))
  assert.deepEqual((await ask('GET', '/')).body, { protocol: 'yap', version: 2 })

  // Asking about computers that do not exist leaves nothing behind.
  const stored = () => readdirSync(state, { recursive: true }).filter(f => /[0-9a-f]{64}\.sqlite$/.test(String(f))).filter(f => new Database(join(state, String(f)), { readonly: true }).query("SELECT 1 FROM sqlite_master WHERE name IN ('kv', 'browser', 'held')").all().length).length
  for (let i = 0; i < 5; i++) {
    const nobody = `${i}`.padStart(16, '0')
    assert.equal((await ask('GET', `/d/${nobody}/held`)).status, 404)
    assert.equal((await ask('DELETE', `/d/${nobody}`)).status, 404)
    assert.equal((await ask('POST', '/code', 'x', { device: nobody })).status, 401)
    assert.equal((await ask('POST', '/claim', '', { v: 2, device: nobody, code: 'x' })).status, 403)
    const line = new WebSocket(`${relay.replace('http', 'ws')}/line?device=${nobody}`, ['yap.2', 'yap.t.x'])
    assert.equal(await new Promise(r => (line.onclose = e => r(e.code))), 4401)
  }
  assert.equal(stored(), 0)

  // A code while the computer is not there is not spent, and a few wrong guesses don't spoil it for whoever has it.
  const p = (await ask('POST', '/pair')).body
  assert.equal((await ask('POST', '/claim', '', { v: 2, device: p.device, code: p.code })).status, 503)
  assert.equal(stored(), 1, 'pairing is what stores')
  assert.equal((await ask('POST', '/claim', '', { v: 2, device: p.device, code: p.code })).status, 503)
  for (let i = 0; i < 5; i++) assert.equal((await ask('POST', '/claim', '', { v: 2, device: p.device, code: 'nope' })).status, 403)
  assert.equal((await ask('POST', '/claim', '', { v: 2, device: p.device, code: p.code })).status, 503, 'still good')
  assert.equal((await ask('POST', '/claim', '', { v: 2, device: p.device, code: p.code, more: 'x'.repeat(5000) })).status, 410, 'nothing that long is read')
  // A page or a yap from before the line was encrypted is told what to do, and spends nothing.
  assert.equal((await ask('POST', '/claim', '', { device: p.device, code: p.code })).status, 410)
  assert.match((await ask('POST', `/d/${p.device}/hello`, 'x', {})).body.error, /yap pair/)
  assert.equal((await fetch(`${relay}/connect?device=${p.device}`, { headers: { upgrade: 'websocket', connection: 'upgrade' } })).status, 426)

  const offer = await links.offer(relay)
  assert.equal(offer.link, null, 'no page of ours for this relay, and it does not get to name one')
  await until('the computer is up', () => links.status().connected)
  const saved = await Yap.pair(relay, offer.code, 'Chrome')
  assert.equal(saved.name, 'desk')
  await assert.rejects(Yap.pair(relay, offer.code, 'again'), says(403), 'a code works once')
  const { device, secret } = JSON.parse(file.text!)
  assert.equal((await ask('POST', '/code', 'wrong', { device })).status, 401)

  // Two of one code at the same moment: one gets it.
  const { code } = (await ask('POST', '/code', secret, { device })).body
  const race = await Promise.all([1, 2, 3, 4].map(() => ask('POST', '/claim', '', { v: 2, device, code })))
  assert.deepEqual(race.map(r => r.status).sort(), [200, 403, 403, 403])

  const yap = new Yap(saved)
  await until('on', () => yap.status === 'on')
  assert.deepEqual(await yap.call('hello'), { verb: 'hello' } as any)
  // Four images' worth up, a big diff down.
  const big = 'x'.repeat(20_000_000)
  assert.equal(((await yap.call('chat', { text: big })) as any).size, big.length)
  assert.equal(((await yap.call('chat.diff')) as any).patch.length, 450_000)
  let states = 0
  yap.watch('state', null, () => states++)
  await until('pushed', () => states)

  // A second browser, and the first is still there.
  const second = new Yap(await Yap.pair(relay, (await links.offer()).code, 'Phone'))
  await until('on', () => second.status === 'on')
  assert.equal(yap.status, 'on')
  assert.deepEqual(links.list().map(b => [b.name, b.on]), [['Chrome', true], ['Phone', true]])

  // The computer leaves mid-call: the page hears it now, not after half a minute.
  hang = true
  const at = Date.now()
  ran.length = 0
  const cut = yap.call('hello').then(() => null, e => e)
  await until('it runs', () => ran.some(r => r[0] === 'hello'))
  links.stop()
  assert.ok(says(503)(await cut))
  assert.ok(Date.now() - at < 6000, 'at once')
  assert.equal(yap.status, 'away')
  hang = false

  // Left for later: listed, cancelled, and the rest done in order when it is back.
  ran.length = 0
  await yap.hold({ text: 'one' }, 'held-0001')
  await yap.hold({ text: 'two' }, 'held-0002')
  await yap.hold({ text: 'three' }, 'held-0003')
  await yap.hold({ text: 'one' }, 'held-0001')
  assert.deepEqual((await yap.held()).map(h => h.id), ['held-0001', 'held-0002', 'held-0003'])
  assert.deepEqual(await second.held(), [], 'only its own')
  await assert.rejects(second.unhold('held-0002'), says(404))
  await yap.unhold('held-0002')
  for (let i = 0; i < 20; i++) await second.hold({ text: 'x' })
  await assert.rejects(second.hold({ text: 'x' }), says(429))
  // Twenty each: one browser cannot take the places of another.
  await yap.hold({ text: 'x' }, 'held-0004')
  await yap.unhold('held-0004')
  assert.equal((await ask('GET', `/d/${device}/held/%zz`, saved.token)).status, 400)
  for (const h of await second.held()) await second.unhold(h.id)
  assert.equal((await fetch(`${relay}/d/${device}/held/held-0009`, { method: 'PUT', headers: { authorization: `Bearer ${saved.token}` }, body: 'x'.repeat(1_100_000) })).status, 413)

  // A computer that goes to sleep: upgraded, then never reads or answers another byte.
  const dead = connect(port, '127.0.0.1')
  const dial = () => dead.write(`GET /connect?v=2&device=${device} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${secret}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`)
  const told: string[] = []
  second.onStatus(s => told.push(s))
  dial()
  await new Promise<void>(up => dead.once('data', () => (dead.pause(), up())))
  await Bun.sleep(7000)
  assert.equal(second.status, 'away', 'the relay gives it up by itself')
  assert.ok(!told.includes('on'))
  await assert.rejects(second.call('hello'), says(503))

  // It wakes and dials again: everybody is back without doing a thing.
  links = computer()
  await until('back', () => yap.status === 'on' && second.status === 'on')
  await until('taken', async () => !(await yap.held()).length && ran.filter(r => r[0] === 'chat').length === 2)
  assert.deepEqual(ran.filter(r => r[0] === 'chat').map(r => r[1].text), ['one', 'three'])
  // The first look, and one more on the new line.
  await until('still watching', () => states >= 2)
  // Left while it is there: taken at once.
  await yap.hold({ text: 'four' })
  await until('taken', () => ran.some(r => r[1]?.text === 'four'))

  // Removed while the line is down: the relay lets go of it when the computer is back, by itself.
  const third = new Yap(await Yap.pair(relay, (await links.offer()).code, 'Old laptop'))
  await until('on', () => third.status === 'on')
  links.stop()
  await until('away', () => third.status === 'away')
  links.remove(third.saved.id)
  links = computer()
  await until('out', () => third.status === 'revoked')
  assert.equal((await ask('GET', `/d/${device}/held`, third.saved.token)).status, 401)
  await until('back', () => yap.status === 'on' && second.status === 'on')

  // One browser out, then all of them.
  links.remove(saved.id)
  await until('told', () => yap.status === 'revoked')
  assert.equal((await ask('GET', `/d/${device}/held`, saved.token)).status, 401)
  const gone = new Yap(saved)
  await until('a removed browser is told so when it dials', () => gone.status === 'revoked')
  assert.equal(second.status, 'on')
  assert.equal(await links.unpair(), true)
  await until('told', () => second.status === 'revoked')
  assert.equal((await ask('POST', '/code', secret, { device })).status, 401)
  dead.destroy()

  // A computer that never came and one that left take no room, and nobody gets to ask without end.
  await until('nothing is kept', () => stored() === 0)
  const asked: number[] = []
  for (let i = 0; i < 31; i++) asked.push((await ask('POST', '/claim', '', { v: 2, device, code: 'x' })).status)
  assert.ok(asked.includes(429), 'guesses are counted')
  const made: number[] = []
  for (let i = 0; i < 11; i++) made.push((await ask('POST', '/pair')).status)
  assert.ok(made.includes(429), 'and new computers')
  console.log('relay ok')
} finally {
  if (process.platform === 'win32') Bun.spawnSync(['taskkill', '/pid', String(dev.pid), '/t', '/f'], { stdout: 'ignore', stderr: 'ignore' })
  else dev.kill()
  await dev.exited
  await Bun.sleep(300)
  rmSync(state, { recursive: true, force: true, maxRetries: 5 })
}
process.exit(0)
