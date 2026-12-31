// The window's own rules: who gets in, and who is on top.
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Agent, Desk, Doors, appBrowser, byNeed, others, page, proof } from './window'
import { Chats, short } from './chat'
import { Sessions } from './sessions'
import { which } from './start'
import { SqliteStore } from './store'
import { local } from './wire'

const HOST = '127.0.0.1:4193'
const HERE = `http://${HOST}`

// ---- Signing in
/** What src/app/app.js does with the key. */
const sign = (pass: string, at: number, method: string, path: string) => {
  const [until, id, key] = pass.split('.')
  return `${until}.${id}.${at}.${createHmac('sha256', key).update(`${at} ${method} ${path}`).digest('base64url')}`
}
{
  let now = 1_000_000
  const doors = new Doors('the token', () => now)
  const ask = (page: string, method = 'GET', path = '/api/app') => doors.knows(new Request(HERE + path, { method, headers: { 'x-yap-page': page } }))

  const t = doors.ticket()
  const pass = doors.enter(t)!
  assert.equal(doors.enter(t), null, 'a used ticket lets nobody in')
  assert.equal(doors.enter(''), null)
  assert.equal(doors.enter('made-up'), null)
  const old = doors.ticket()
  now += 60_000
  assert.equal(doors.enter(old), null, 'a ticket is good for a minute')

  assert.ok(ask(sign(pass, now, 'GET', '/api/app')), 'the page reads')
  assert.ok(ask(sign(pass, now, 'GET', '/api/agents/chat/x'), 'GET', '/api/agents/chat/x?after=3'))
  assert.ok(ask(sign(pass, now, 'POST', '/api/app'), 'POST'), 'the page changes things')
  assert.ok(doors.knows(new Request(`${HERE}/api/stream?page=${sign(pass, now, 'GET', '/api/stream')}`)), 'the stream, which can carry no header')
  const got = sign(pass, now, 'GET', '/api/app')
  assert.ok(!ask(got, 'POST') && !ask(got, 'GET', '/api/settings'), 'one call is signed and no other, for whoever caught it')
  assert.ok(!doors.knows(new Request(HERE + '/api/app', { headers: { cookie: `yap_4193=${pass}; page=${got}` } })), 'nothing a browser sends by itself lets anyone in')
  for (const bad of ['', '..', '...', pass, `${got}.x`, got.slice(0, -1), sign(pass.replace(/^\d+/, n => `${Number(n) + 1}`), now, 'GET', '/api/app'), sign(`${pass}x`, now, 'GET', '/api/app')]) assert.ok(!ask(bad), bad)
  assert.ok(new Doors('the token', () => now).knows(new Request(`${HERE}/api/app`, { headers: { 'x-yap-page': got } })), 'yap started again: the window stays signed in')
  assert.ok(!new Doors('a new token', () => now).knows(new Request(`${HERE}/api/app`, { headers: { 'x-yap-page': got } })), 'a new token signs it out')
  now += 60_000
  assert.ok(!ask(got), 'a minute later')
  now += 31 * 24 * 60 * 60_000
  assert.ok(!ask(sign(pass, now, 'GET', '/api/app')), 'a month later')

  // A link that carries a secret goes by a ticket of its own, once.
  const link = 'https://rinai.dev/agents#pair=secret'
  const hop = doors.ticket(link)
  assert.equal(doors.link(hop), link)
  assert.equal(doors.link(hop), null)
  assert.equal(doors.enter(doors.ticket(link)), null, 'it signs nobody in')
  assert.equal(doors.link(doors.ticket()), null)
}

// ---- Whose browser is it, on a computer with more people. The tables are Linux's own.
{
  const row = (local: string, remote: string, uid: number) => `   1: ${local} ${remote} 01 00000000:00000000 00:00000000 00000000  ${uid}        0 20755 1 0000 100 0 0 10 5`
  const table = (uid: number) => ['  sl  local_address rem_address   st tx_queue', row('0100007F:104A', '0100007F:C001', 1000), row('0100007F:C001', '0100007F:104A', uid)].join('\n')
  assert.ok(!others(table(1000), 0xc001, 4170, 1000))
  assert.ok(others(table(1001), 0xc001, 4170, 1000), "somebody else's")
  assert.ok(others(row('0000000000000000FFFF00000100007F:C001', '0000000000000000FFFF00000100007F:104A', 1001), 0xc001, 4170, 1000), 'over IPv6 too')
  assert.ok(!others(table(0), 0xc001, 4170, 1000), "a proxy of the system's")
  assert.ok(!others(row('0100007F:C001', '0100007F:0050', 1001), 0xc001, 4170, 1000), 'on its way to another program')
}

// ---- The token goes to yap and to nothing else that answers on its port
{
  assert.equal(proof('a token', 4170, '00ff'), 'e5c1e96cc94327a57c0bfae1dc230f0c1638f9374e8885e7def462cdac318589', "the icon's own check has the same")
  const home = mkdtempSync(join(tmpdir(), 'yap-proof-'))
  writeFileSync(join(home, 'token'), 'a token')
  const heard: string[] = []
  // It passes the question on to a yap elsewhere, whose answer is for another port.
  const other = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: q => (heard.push(`${new URL(q.url).pathname.split('/').slice(0, 3).join('/')} ${q.headers.get('x-yap-token')}`), Response.json({ proof: proof('a token', 4170, q.url.split('/').pop()!) })) })
  const run = async (...args: string[]) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, 'cli.ts'), ...args], { env: { ...process.env, YAP_HOME: home, YAP_PORT: String(other.port), YAP_AGENT: '' }, stdin: new Blob(['{"session_id":"x"}']), stdout: 'pipe', stderr: 'pipe', windowsHide: true })
    return (await new Response(p.stderr).text()) + (await p.exited)
  }
  try {
    const [status, hook, say, mcp] = await Promise.all([run('status'), run('hook', 'prompt', 'codex'), run('say', 'hi'), run('mcp')])
    for (const r of [status, say, mcp]) assert.match(r, /can't show that it is your yap/)
    assert.equal(hook, '0', 'a hook says nothing')
    assert.deepEqual([...new Set(heard)], ['/api/proof null'], 'only the question went out')
    assert.equal(heard.length, 4)
    // Claude Code's hook has a question yap left with its answer, and asks it first.
    const sh = which('sh')
    if (sh) {
      const claude = async (want: string) => {
        heard.length = 0
        writeFileSync(join(home, 'hook'), `${'ab'.repeat(32)} ${want}\n`)
        const p = Bun.spawn([sh, join(import.meta.dir, '..', 'hooks', 'yap.sh').replace(/\\/g, '/'), 'pre'], { env: { ...process.env, YAP_HOME: home, YAP_PORT: String(other.port), YAP_AGENT: '', YAP_SESSION: '' }, stdin: new Blob(['{"session_id":"x"}']), stdout: 'pipe', stderr: 'pipe', windowsHide: true })
        return (await new Response(p.stdout).text()) + (await p.exited)
      }
      assert.equal(await claude(proof('a token', other.port!, 'ab'.repeat(32))), '0')
      assert.deepEqual(heard, ['/api/proof null'], 'it hears nothing and gets no say')
      await claude(proof('a token', 4170, 'ab'.repeat(32)))
      assert.deepEqual(heard, ['/api/proof null', '/api/hook a token'], 'who knows the answer gets the event')
    }
  } finally {
    await other.stop(true)
    rmSync(home, { recursive: true, force: true })
  }
}

// ---- The very first command: yap takes its port before it writes its token, so what is asked in between is asked again
{
  const home = mkdtempSync(join(tmpdir(), 'yap-first-'))
  const answers: (() => Response)[] = [
    () => (writeFileSync(join(home, 'token'), 'a token'), new Response('forbidden', { status: 403 })),
    () => Response.json({ error: 'starting' }, { status: 503 }),
  ]
  const heard: string[] = []
  const young: Bun.Server<undefined> = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (q): Response => {
      const { pathname } = new URL(q.url)
      if (pathname.startsWith('/api/proof/')) return Response.json({ proof: proof('a token', young.port!, pathname.split('/').pop()!) })
      heard.push(pathname)
      if (pathname === '/api/state' && answers.length) return answers.shift()!()
      return Response.json(pathname === '/api/state' ? { activity: {}, projects: [], tickets: [] } : {})
    },
  })
  try {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, 'cli.ts'), 'stop'], { env: { ...process.env, YAP_HOME: home, YAP_PORT: String(young.port), YAP_AGENT: '' }, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', windowsHide: true })
    assert.doesNotMatch(await new Response(p.stderr).text(), /refused|isn't yap/)
    assert.deepEqual(heard.slice(0, 3), ['/api/state', '/api/state', '/api/state'])
  } finally {
    await young.stop(true)
    rmSync(home, { recursive: true, force: true })
  }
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
  const order = [a('stopped', 'stopped', 8), a('done', 'done', 9), a('new', 'working', 8), a('idle', 'idle', 9), a('asked last', 'waiting', 5), a('old', 'working', 2), a('failed', 'failed', 1), a('asked first', 'waiting', 3)].sort(byNeed).map(x => x.id)
  assert.deepEqual(order, ['asked first', 'asked last', 'failed', 'new', 'old', 'idle', 'done', 'stopped'])
}

// ---- A chat is named by its first message, cut between words
{
  assert.equal(short('\n  Fix the login \nand more', 80), 'Fix the login')
  assert.equal(short('Run exactly this: node -e "setTimeout(()=>{},30000)" and tell me when it is done with it', 60), 'Run exactly this: node -e "setTimeout(()=>{},30000)" and…')
  assert.equal(short('a'.repeat(30), 10), `${'a'.repeat(9)}…`)
  assert.equal(short(`${'a'.repeat(8)}😀bcdef`, 10), `${'a'.repeat(8)}…`)
  assert.equal(short('one two three', 13), 'one two three')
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
  assert.deepEqual(states(), { 'c-bad': 'failed', 'c-run': 'working', 'terminal-1': 'working', [id]: 'working', 'c-cut': 'stopped', 'c-pr': 'done' }, 'each once, a stopped one is not a failed one, and yesterday is over')

  // One whose turn ended on a question waits in its own window: seen here, announced nowhere, over once it works again.
  const stop = (said: string) => sessions.hook('stop', { session_id: 'terminal-1', cwd, last_assistant_message: said })
  const term = () => desk.agents().find(a => a.id === 'terminal-1')!
  await stop('Added it.\n\nShould I push it?')
  assert.deepEqual([term().state, term().wants, term().asks], ['idle', 'Should I push it?', []])
  assert.ok(!('wants' in (await local(sessions)('sessions', { cwd }) as any[]).find(s => s.id === 'terminal-1')), 'not for the other agents')
  assert.deepEqual(await desk.say('session', 'terminal-1', 'Yes'), { read: false }, 'nothing wakes it here, and the window says so')
  await sessions.yap('turn', { session: 'terminal-1', cwd })
  assert.equal(term().wants, undefined)

  now += 1000
  const q = await sessions.say({ from: whole, cwd, text: 'Blue or green?', to: '@user', kind: 'question' })
  const top = desk.agents()[0]!
  assert.deepEqual([top.id, top.kind, top.state, top.name, top.asks], [id, 'spawn', 'waiting', 'Build it', [{ id: q.id, text: 'Blue or green?' }]], 'the one that asks is first')
  now += 1000
  assert.equal(desk.agents()[0]!.at, now - 1000, 'waiting since it asked')

  await sessions.yap('will-run', { session: whole, cwd, command: 'ls' })
  await desk.say('spawn', id, 'Green', q.id)
  await sessions.say({ from: 'terminal-1', cwd, text: 'I am in a.ts', to: id })
  const you = desk.read('spawn', id).events
  assert.deepEqual(you.map(e => [e.n, e.kind, e.text]), [[1, 'you', 'Build it\nand test it'], [2, 'you', 'Green']], 'what the person said is there, what another agent said is not')
  assert.deepEqual(desk.read('spawn', id, 1).events.map(e => e.n), [2])
  assert.equal(states()[id], 'working', 'answered')
  const heard = (await sessions.yap('turn', { session: whole, cwd })) as { context?: string }
  assert.match(heard.context ?? '', /Green/)
  assert.match(heard.context ?? '', /unverified/, 'an agent can open a window too: the answer claims no more than it can prove')

  await assert.rejects(async () => desk.stop('session', 'terminal-1'), /your own terminal/)
  await assert.rejects(async () => desk.read('chat', 'c-gone'), /gone/)
  // A chat hears it as a turn: told where it came from, and to get on with it.
  {
    const prompts: string[] = []
    const store = new SqliteStore(new Database(':memory:'))
    const real = new Chats({ run: async (o: any) => (prompts.push(o.prompt), { ok: true, text: '' }) } as any, ws, cwd, store, () => now)
    const p = { id: 1, name: 'p', path: cwd, base: 'main' } as any
    const { thread } = await real.say(p, 'from the browser')
    const idle = async () => { while (real.read(thread).busy) await Bun.sleep(0) }
    await idle()
    await new Desk(sessions, real, () => [p], () => {}, () => now).say('chat', thread, 'Now the footer')
    await idle()
    assert.ok(!/unverified/.test(prompts[0]!), 'a paired browser is the person')
    assert.match(prompts[1]!, /^Now the footer\n[^]*typed in the yap window \(unverified\)[^]*Do what it asks as you would/)
    assert.equal(real.read(thread).events.filter(e => e.kind === 'you')[1]!.text, 'Now the footer', 'on screen it is what was typed')
  }
  // The person's own start, stop and what waited: with the real chats.
  {
    const store = new SqliteStore(new Database(':memory:'))
    const runs: any[] = []
    let finish: (r: any) => void = () => {}
    const made: string[] = []
    const git = { ...ws, tip: async () => '', worktree: async (_r: string, _d: string, b: string) => void made.push(b) }
    const real = new Chats({ run: (o: any) => (runs.push(o), new Promise(r => ((finish = r), o.signal.addEventListener('abort', () => r({ ok: false, text: '' }))))) } as any, git, cwd, store, () => now, undefined, { agents: async () => [{ id: 'codex', name: 'Codex', models: [{ id: 'm', name: 'M' }], efforts: ['low'] }] })
    const p = { id: 1, name: 'p', path: cwd, base: 'main' } as any
    const d = new Desk(sessions, real, () => [p], () => {}, () => now)
    const settle = async (n: number) => { while (runs.length < n) await Bun.sleep(0) }
    await assert.rejects(d.start({ project: 'q', text: 'x' }), /no longer in yap/)
    await assert.rejects(d.start({ project: 'p', text: ' ' }), /Say what/)
    await assert.rejects(d.start({ project: 'p', text: 'x', model: 'other' }), /has no model/)
    const { kind, id: c } = await d.start({ project: 'p', text: 'Fix the footer', model: 'm', effort: 'low', plan: true })
    await settle(1)
    assert.deepEqual([kind, made, runs[0].agent, runs[0].model, runs[0].effort, runs[0].readOnly], ['chat', [`yap/chat-${c}`], 'codex', 'm', 'low', true])
    assert.match(runs[0].prompt, /typed in the yap window \(unverified\)/)
    assert.deepEqual(d.unqueue('chat', c), { queued: null, images: [] })
    await d.say('chat', c, 'say banana')
    assert.deepEqual(d.unqueue('chat', c), { queued: 'say banana', images: [] })
    await d.say('chat', c, 'say banana')
    assert.deepEqual(d.stop('chat', c), { queued: 'say banana', images: [] }, 'stopped: what waited comes back')
    while (real.read(c).busy) await Bun.sleep(0)
    assert.deepEqual([d.agents().find(a => a.id === c)!.state, d.agents().find(a => a.id === c)!.doing], ['stopped', 'Stopped'])
    await d.say('chat', c, 'say apple')
    await settle(2)
    finish({ ok: true, text: '' })
    while (real.read(c).busy) await Bun.sleep(0)
    await Bun.sleep(0)
    assert.equal(runs.length, 2, 'and is never sent by itself')

    // Removing the project ends both kinds and says how many; not the person's own session.
    await d.say('chat', c, 'more')
    const bg = await sessions.spawn({ cwd, text: 'in the background' })
    assert.equal(await d.working(p), 3)
    // The first one is needed below: only the second is stopped here.
    const one = new Desk({ ...sessions, list: () => sessions.list(), inbox: () => [], spawns: (i?: string) => sessions.spawns(i), stopSpawn: (i: string, why?: string) => sessions.stopSpawn(i, why), spawnsIn: async () => sessions.spawns(bg.id) } as any, real, () => [], () => {}, () => now)
    assert.equal(await one.halt(p), 2)
    while (real.read(c).busy || !sessions.spawns(bg.id)[0]!.done) await Bun.sleep(0)
    const gone = sessions.spawns(bg.id)[0]!
    assert.deepEqual([gone.stopped, gone.ok, gone.result], [true, false, 'Stopped: its project was removed from yap.'])
    stopped = false
  }
  desk.folder('session', 'terminal-1')
  assert.equal(shown.length, 1)
  assert.deepEqual(desk.read('chat', 'c-run', 1).events.map(e => e.n), [2], 'only what is new')

  desk.stop('spawn', id)
  await Bun.sleep(0)
  await Bun.sleep(0)
  assert.ok(stopped)
  assert.equal(states()[id], 'stopped', 'a person did that: it did not fail')
  const read = desk.read('spawn', id)
  assert.deepEqual([read.doing, read.can.stop, read.can.say, read.events[0]!.kind, read.events.at(-1)!.kind, read.events.at(-1)!.text], ['Stopped', false, false, 'you', 'error', 'stopped'])
  const end2 = sessions.inbox().at(-1)!
  assert.deepEqual([end2.kind, end2.ok, end2.stopped, end2.text], ['spawn', false, true, 'Stopped from the yap window.'])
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
