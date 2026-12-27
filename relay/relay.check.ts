// The relay in workerd, with the daemon's real Bridge on one end and web calls on the other: `bun run check`, ~10 s.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Bridge, pair } from '../src/bridge'

const port = 8799
const relay = `http://127.0.0.1:${port}`
const state = mkdtempSync(join(tmpdir(), 'yap-relay-'))
const dev = Bun.spawn(['bun', 'x', 'wrangler', 'dev', '-c', 'wrangler.rinai.jsonc', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state, '--show-interactive-dev-session=false'], {
  cwd: import.meta.dir, stdout: 'ignore', stderr: 'ignore', stdin: 'ignore', windowsHide: true,
})
const until = async (what: string, ok: () => unknown) => {
  for (let i = 0; i < 300; i++) {
    if (await ok()) return
    await Bun.sleep(100)
  }
  throw new Error(`never: ${what}`)
}
const call = async (path: string, token: string, body: object = {}) => {
  const r = await fetch(`${relay}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
  return { status: r.status, body: (await r.json()) as any }
}
const claim = async (p: { device: string; code: string }) => (await call('/claim', '', p)).body.token as string

try {
  await until('the relay is up', () => fetch(relay).then(r => r.ok, () => false))

  const first = await pair(relay, null)
  assert.equal(first.app, 'https://rinai.dev/agents')
  const one = await claim(first)
  const hello = `/d/${first.device}/hello`
  assert.equal((await call(hello, one)).status, 503, 'no machine yet')

  // A machine that goes to sleep: upgraded, then never reads or answers another byte.
  const dead = connect(port, '127.0.0.1')
  dead.write(`GET /connect?device=${first.device} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${first.secret}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`)
  await new Promise<void>(up => dead.once('data', () => (dead.pause(), up())))

  // It wakes and dials again. The dead socket is still there, and calls go to the new one.
  let hang = false
  const bridge = new Bridge(first, async verb => (hang ? new Promise(() => {}) : { verb }))
  await until('the bridge is up', () => bridge.connected)
  assert.deepEqual(await call(hello, one), { status: 200, body: { verb: 'hello' } })

  // A second browser, and the first still works.
  const second = await pair(relay, first)
  assert.equal(second.device, first.device)
  const two = await claim(second)
  assert.equal((await call(hello, two)).status, 200)
  assert.equal((await call(hello, one)).status, 200, 'the first browser is still connected')
  assert.equal((await call('/code', 'wrong', { device: first.device })).status, 401)
  assert.equal(await claim(second), undefined, 'a code works once')

  // The machine leaves mid-call: the page hears it now, not after 25 s.
  hang = true
  const at = Date.now()
  const cut = call(hello, one)
  await Bun.sleep(300)
  bridge.stop()
  assert.equal((await cut).status, 503)
  assert.ok(Date.now() - at < 5000, 'at once')
  dead.destroy()
  console.log('relay ok')
} finally {
  if (process.platform === 'win32') Bun.spawnSync(['taskkill', '/pid', String(dev.pid), '/t', '/f'], { stdout: 'ignore', stderr: 'ignore' })
  else dev.kill()
  await dev.exited
  await Bun.sleep(300)
  rmSync(state, { recursive: true, force: true, maxRetries: 5 })
}
process.exit(0)
