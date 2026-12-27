// The window's own rules: who gets in, and who is on top.
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { type Agent, Desk, Doors, appBrowser, byNeed, page } from './window'
import type { Chats } from './chat'
import { Sessions } from './sessions'
import { SqliteStore } from './store'

const HOST = '127.0.0.1:4193'
const HERE = `http://${HOST}`

// ---- Signing in
{
  let now = 1_000_000
  const doors = new Doors('the token', 4193, () => now)
  const ask = (headers: Record<string, string>, method = 'GET') => doors.knows(new Request(`${HERE}/api/app`, { method, headers: { host: HOST, ...headers } }))

  const t = doors.ticket()
  const set = doors.enter(t)
  assert.ok(set?.includes('HttpOnly') && set.includes('SameSite=Strict'), 'the cookie is out of reach of scripts and other sites')
  assert.equal(doors.enter(t), null, 'a used ticket lets nobody in')
  assert.equal(doors.enter(null), null)
  assert.equal(doors.enter('made-up'), null)
  const old = doors.ticket()
  now += 60_000
  assert.equal(doors.enter(old), null, 'a ticket is good for a minute')

  const cookie = set!.split(';')[0]!
  assert.ok(ask({ cookie, 'sec-fetch-site': 'same-origin' }), 'the page reads')
  assert.ok(ask({ cookie, origin: HERE, 'sec-fetch-site': 'same-origin' }, 'POST'), 'the page changes things')
  assert.ok(ask({ cookie: `other=1; ${cookie}; more=2` }), 'among other cookies')
  assert.ok(!ask({}), 'no cookie')
  assert.ok(!ask({ cookie: 'yap_4193=' }))
  assert.ok(!ask({ cookie: 'yap_4193=99999999999999.abc.def' }), 'a cookie nobody signed')
  assert.ok(!ask({ cookie: cookie.replace(/=(\d+)/, (_, n) => `=${Number(n) + 1}`) }), 'a cookie made to last longer')
  assert.ok(!ask({ cookie, origin: 'https://evil.example' }, 'POST'), 'a foreign origin')
  assert.ok(!ask({ cookie, origin: 'http://127.0.0.1:3000' }, 'POST'), "another port's page")
  assert.ok(!ask({ cookie, 'sec-fetch-site': 'same-site' }), "another port's page, reading: the browser sends it the cookie")
  assert.ok(!ask({ cookie, 'sec-fetch-site': 'cross-site' }))
  assert.ok(!ask({ cookie }, 'POST'), 'a change that says no origin')
  assert.ok(new Doors('the token', 4193, () => now).knows(new Request(HERE, { headers: { host: HOST, cookie } })), 'yap started again: the window stays signed in')
  assert.ok(!new Doors('a new token', 4193, () => now).knows(new Request(HERE, { headers: { host: HOST, cookie } })), 'a new token signs it out')
  now += 31 * 24 * 60 * 60_000
  assert.ok(!ask({ cookie }), 'a month later')
}

// ---- The page's files, and nothing beside them
{
  assert.equal((await page('/app')).status, 200)
  assert.match((await page('/app')).headers.get('content-security-policy')!, /default-src 'none'/)
  for (const p of ['/app/yap.ico', '/app/yap.svg', '/app/app.js', '/app/demo.js', '/app/hanken-grotesk-latin.woff2']) assert.equal((await page(p)).status, 200, p)
  for (const p of ['/app/../server.ts', '/app/..%2fserver.ts', '/app/..\\window.ts', '/app/nothing.js', '/app/']) assert.equal((await page(p)).status, p === '/app/' ? 200 : 404, p)
}

// ---- Who is on top
{
  const a = (id: string, state: Agent['state'], at: number): Agent => ({ id, state, at, kind: 'chat', name: id, project: 'p', doing: '', task: null, asks: [] })
  const order = [a('done', 'done', 9), a('new', 'working', 8), a('idle', 'idle', 9), a('asked last', 'waiting', 5), a('old', 'working', 2), a('failed', 'failed', 1), a('asked first', 'waiting', 3)].sort(byNeed).map(x => x.id)
  assert.deepEqual(order, ['asked first', 'asked last', 'failed', 'new', 'old', 'idle', 'done'])
}

// ---- The real registry behind it: a question goes up, its answer reaches the one who asked
{
  let now = 1_800_000_000_000
  const cwd = process.cwd()
  const ws = { where: async () => ({ top: cwd, common: `${cwd}/.git` }), changed: async () => [], snapshot: async () => null, conflicts: async () => null } as any
  let end: (r: { ok: boolean; text: string }) => void = () => {}
  let stopped = false
  const runner = { run: (o: any) => new Promise<any>(r => ((end = r), o.signal.addEventListener('abort', () => ((stopped = true), r({ ok: false, text: 'killed' }))))) }
  const sessions = new Sessions(ws, new SqliteStore(new Database(':memory:')), () => now, { wake: async () => false }, runner, () => 5)
  const chat = (thread: string, busy: boolean, events: { kind: string; text: string }[], more = {}) => ({ thread, project: 'p', branch: null, task: null, pr: null, busy, at: now, title: `chat ${thread}`, events: events.map((e, i) => ({ n: i + 1, at: now, ...e })), ...more })
  const threads = [
    chat('c-run', true, [{ kind: 'you', text: 'go' }, { kind: 'tool', text: 'Edit a.ts' }]),
    chat('c-bad', false, [{ kind: 'you', text: 'go' }, { kind: 'error', text: 'it broke' }]),
    chat('c-cut', false, [{ kind: 'you', text: 'go' }, { kind: 'error', text: 'stopped' }]),
    chat('c-pr', false, [{ kind: 'you', text: 'go' }, { kind: 'done', text: '' }], { pr: { number: 1, url: 'x' } }),
    chat('c-old', false, [{ kind: 'you', text: 'go' }, { kind: 'done', text: '' }], { at: now - 25 * 3_600_000 }),
    chat('c-gone', false, [{ kind: 'you', text: 'go' }], { project: 'removed' }),
  ]
  const chats = { list: () => threads, read: (id: string, after = 0) => { const t = threads.find(t => t.thread === id)!; return { ...t, events: t.events.filter(e => e.n > after) } } } as unknown as Chats
  const shown: string[] = []
  const desk = new Desk(sessions, chats, () => [{ id: 1, name: 'p', path: cwd } as any], p => void shown.push(p), () => now)
  const states = () => Object.fromEntries(desk.agents().map(a => [a.id, a.state]))

  await sessions.yap('turn', { session: 'terminal-1', cwd })
  const { id } = await sessions.spawn({ cwd, text: 'Build it\nand test it' })
  const whole = (sessions as any).spawned.keys().next().value as string
  await sessions.yap('join', { session: whole, cwd })
  assert.deepEqual(states(), { 'c-bad': 'failed', 'c-run': 'working', 'terminal-1': 'working', [id]: 'working', 'c-cut': 'idle', 'c-pr': 'done' }, 'each once, a stopped one is not a failed one, and yesterday is over')

  now += 1000
  const q = await sessions.say({ from: whole, cwd, text: 'Blue or green?', to: '@user', kind: 'question' })
  const top = desk.agents()[0]!
  assert.deepEqual([top.id, top.kind, top.state, top.name, top.asks], [id, 'spawn', 'waiting', 'Build it', [{ id: q.id, text: 'Blue or green?' }]], 'the one that asks is first')
  now += 1000
  assert.equal(desk.agents()[0]!.at, now - 1000, 'waiting since it asked')

  await desk.say('spawn', id, 'Green', q.id)
  assert.equal(states()[id], 'working', 'answered')
  const heard = (await sessions.yap('turn', { session: whole, cwd })) as { context?: string }
  assert.match(heard.context ?? '', /Green/)
  assert.match(heard.context ?? '', /unverified/, 'an agent can open a window too: the answer claims no more than it can prove')

  await assert.rejects(async () => desk.stop('session', 'terminal-1'), /your own terminal/)
  await assert.rejects(async () => desk.read('chat', 'c-gone'), /gone/)
  desk.folder('session', 'terminal-1')
  assert.equal(shown.length, 1)
  assert.deepEqual(desk.read('chat', 'c-run', 1).events.map(e => e.n), [2], 'only what is new')

  desk.stop('spawn', id)
  await Bun.sleep(0)
  await Bun.sleep(0)
  assert.ok(stopped)
  assert.equal(states()[id], 'failed')
  const read = desk.read('spawn', id)
  assert.deepEqual([read.can.stop, read.can.say, read.events[0]!.kind, read.events.at(-2)!.text], [false, false, 'you', 'Stopped from the yap window.'])
  now += 25 * 3_600_000
  assert.equal(states()[id], undefined, 'a day later it is off the list')
  void end
}

// ---- What opens it
{
  const env = { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF', LOCALAPPDATA: 'C:\\L' }
  const only = (s: string) => (p: string) => p.includes(s)
  assert.match(appBrowser(() => true, env, 'win32')!, /^C:\\PF86.*msedge\.exe$/)
  assert.match(appBrowser(only('chrome.exe'), env, 'win32')!, /chrome\.exe$/)
  assert.equal(appBrowser(() => false, env, 'win32'), null)
}

console.log('window ok')
