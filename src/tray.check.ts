import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Login } from './startup'

const at = mkdtempSync(join(tmpdir(), 'yap-tray-'))
process.env.YAP_HOME = at
const { about, build, busy, chatting, loginCommand, renewLogin, trayOn } = await import('./tray')
const { outdated } = await import('./startup')

const fake = (now: string | null): Login & { now: string | null } => ({
  now,
  value() {
    return this.now
  },
  get() {
    return this.now !== null
  },
  set(c) {
    this.now = c
    return true
  },
})

try {
  // The login entry: an older yap's becomes the icon, one that is off or already the icon is left.
  const old = 'conhost.exe --headless "C:\\bun.exe" "C:\\yap\\src\\cli.ts" start'
  assert.ok(outdated(old) && !outdated(null) && !outdated('"C:\\yap.exe" tray'))
  const l = fake(old)
  assert.ok(renewLogin(l, () => 'icon'))
  assert.equal(l.now, 'icon')
  assert.ok(!renewLogin(l, () => assert.fail('built for nothing')))
  const off = fake(null)
  assert.ok(!renewLogin(off, () => 'icon') && off.now === null, 'one the person turned off stays off')

  // Whether the icon is on.
  assert.equal(trayOn(at), false)
  writeFileSync(join(at, 'tray.pid'), '')
  assert.equal(trayOn(at), false, 'an empty file is no icon')
  writeFileSync(join(at, 'tray.pid'), String(process.pid))
  assert.equal(trayOn(at), true)
  rmSync(join(at, 'tray.pid'))

  assert.ok(about('1.2.3-beta.1').includes('AssemblyVersion("1.2.3.0")'))
  assert.ok(!about('1.0"); evil').includes('"); evil'), 'a version cannot end its own quotes')
  assert.equal(busy(0), null)
  assert.match(busy(1)!, /^1 agent is working/)
  assert.equal(chatting([{ kind: 'session', state: 'working' }, { kind: 'chat', state: 'working' }, { kind: 'chat', state: 'stopped' }]), 1, 'quitting ends no session in a terminal')

  if (process.platform === 'win32') {
    assert.equal(build(), true, 'built the first time')
    assert.equal(build(), false, 'and not again while the source is the same')
    const exe = join(at, 'bin', 'yap.exe')
    assert.equal(loginCommand(), `"${exe}" tray`)
    writeFileSync(join(at, 'bin', 'yap.stamp'), 'older')
    assert.equal(build(), true, 'built again when it changed')
    assert.match(readFileSync(join(at, 'bin', 'yap.txt'), 'utf8'), /cli\.ts/)
    const r = Bun.spawnSync([exe, '--selftest'], { windowsHide: true })
    assert.equal(r.exitCode, 0, r.stdout.toString() + r.stderr.toString())
    console.log(r.stdout.toString().trim())
  }
} finally {
  rmSync(at, { recursive: true, force: true })
}
console.log('tray ok')
