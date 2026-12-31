// The work a browser starts: agents and models, setup, the running app, update from base, the queue, images.
// Fakes for the agents; real git, real processes and real folders, all in one temp folder.
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { claudeArgs, claudeModels, codexArgs, codexLine, codexModels, remembered, KNOWN } from './agent'
import { remote } from './bridge'
import { Chats } from './chat'
import type { AgentInfo, AgentRun, Project } from './ports'
import { Runs, freePort, urlIn } from './run'
import { Sessions } from './sessions'
import { withoutHooks } from './install'
import { hookLauncher, own, spawn, spawnSync, which } from './start'
import { SqliteStore } from './store'
import { LocalWorkspace } from './workspace'

const root = mkdtempSync(join(tmpdir(), 'yap-work-'))
const until = async (what: string, f: () => unknown, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(15)) if (await f()) return
  throw new Error(`never: ${what}`)
}
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })
  assert.equal(r.exitCode, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.toString().trim()
}
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
const is409 = (why: RegExp) => (e: any) => e.status === 409 && why.test(e.message)

// ---- Pure: what the tools are asked and what they say

const codexRun = (o: Partial<AgentRun>) => codexArgs({ cwd: '/w', prompt: '', tmp: '/t', chat: { session: 's1', resume: false, system: '' }, ...o }, { sandbox: 'elevated', model: 'mine' }, 'win32')
{
  const first = codexRun({})
  const line = first.join(' ')
  for (const has of ['-s workspace-write', '--ignore-user-config', '--ignore-rules', '--web-search disabled', 'approval_policy=never', 'network_access=false', 'exclude_tmpdir_env_var=true', 'exclude_slash_tmp=true', '--add-dir=/t', 'windows.sandbox=elevated', '-m mine']) assert.ok(line.includes(has), `codex: ${has}`)
  assert.ok(!/bypass|danger|--ephemeral|--approve/.test(line))
  assert.equal(first.at(-1), '-', 'the prompt goes on stdin, never on the line')
  const next = codexRun({ chat: { session: 's1', resume: true, system: '' }, model: 'm', effort: 'low', images: ['/t/a.png'] })
  assert.deepEqual(next.slice(next.indexOf('-m')), ['-m', 'm', '--effort', 'low', 'resume', '--image=/t/a.png', 's1', '-'])
  assert.ok(next.indexOf('-s') < next.indexOf('resume'), 'a resumed turn says its sandbox again')
  const plan = codexRun({ readOnly: true }).join(' ')
  assert.ok(plan.includes('-s read-only') && !plan.includes('--add-dir'))

  const claude = (o: Partial<AgentRun>) => claudeArgs({ cwd: '/w', prompt: '', ...o }).join(' ')
  assert.match(claude({ model: 'opus', effort: 'high', tmp: '/t' }), /--model opus --effort high .*--add-dir \/t/)
  assert.ok(!claude({ model: 'default' }).includes('--model'), "default is the person's own setting")

  assert.deepEqual(codexLine({ type: 'thread.started', thread_id: 'x' }), { session: 'x' })
  assert.deepEqual(codexLine({ type: 'item.completed', item: { type: 'agent_message', text: 'hi' } }), { text: 'hi' })
  const ran = (command: string) => codexLine({ type: 'item.started', item: { type: 'command_execution', command } }).did
  assert.deepEqual(ran(`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command 'git status'`), ['Shell git status'])
  assert.deepEqual(ran('/bin/bash -lc "ls -la"'), ['Shell ls -la'])
  assert.deepEqual(codexLine({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a', kind: 'add' }, { path: 'b', kind: 'update' }] } }), { did: ['Write a', 'Edit b'] })
  assert.deepEqual(codexLine({ type: 'turn.failed', error: { message: 'no' } }), { failed: 'no' })
  assert.deepEqual(codexLine(null), {})

  const c = claudeModels({ models: [{ value: 'default', supportedEffortLevels: ['low', 'high'] }, { value: 'opus', displayName: 'Opus 5', supportedEffortLevels: ['low', 'high', 'max'] }, { value: 'old', overflow: true }, { value: 'a b; rm' }] })
  assert.deepEqual([c.models, c.efforts], [[{ id: 'default', name: 'Default' }, { id: 'opus', name: 'Opus 5' }], ['low', 'high']])
  const levels = (...l: string[]) => l.map(effort => ({ effort }))
  const x = codexModels({ models: [{ slug: 'a', display_name: 'A', visibility: 'list', priority: 1, supported_reasoning_levels: levels('low', 'ultra') }, { slug: 'b', visibility: 'list', priority: 2, supported_reasoning_levels: levels('low') }, { slug: 'h', visibility: 'hide' }] }, 'b')
  assert.deepEqual([x.models.map(m => m.id), x.efforts], [['b', 'a'], ['low']], "the person's own first, hidden ones left out, efforts every model takes")
  assert.deepEqual([claudeModels(null), codexModels(null)], [KNOWN.claude, KNOWN.codex], 'a tool that says nothing: the short list')

  let asked = 0
  let now = 0
  const agents = remembered(async () => (asked++, []), () => now)
  await Promise.all([agents(), agents()])
  now = 31 * 60_000
  await agents()
  await agents()
  assert.equal(asked, 2, 'asked once, and again behind an answer half an hour later')

  assert.equal(urlIn('  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m'), 'http://localhost:5173/')
  assert.equal(urlIn('listening on http://0.0.0.0:3000.'), 'http://localhost:3000')
  assert.equal(urlIn('see https://example.com/localhost'), null)
}

// ---- The app: a free port, its address, and nothing left behind

/** A program that starts another, both of which stay, and says their pids. */
const family = join(root, 'family.ts')
writeFileSync(
  family,
  `const mode = process.argv[2]
if (mode === 'leaf') { setInterval(() => {}, 1000) }
else {
  const kid = Bun.spawn([process.execPath, import.meta.path, mode === 'root' ? 'middle' : 'leaf'], { stdio: ['ignore', 'inherit', 'inherit'], detached: mode === 'middle' })
  console.log('pid ' + process.pid + '\\npid ' + kid.pid)
  // The middle one goes, so its child is an orphan no walk down the tree finds. Detached, or Bun would end it itself.
  if (mode === 'middle') { kid.unref(); setTimeout(() => process.exit(0), 200) }
  else if (process.argv[3] === 'serve') Bun.serve({ port: Number(process.env.PORT), hostname: '127.0.0.1', fetch: () => new Response('app') })
  setInterval(() => {}, 1000)
}
`,
)
const bun = `"${process.execPath}"`
async function app() {
  const heard: string[] = []
  const runs = new Runs(id => heard.push(id), 50, 400)
  const pids = (id: string) => [...new Set(runs.log(id).lines.flatMap(l => l.text.match(/^pid (\d+)$/)?.[1] ?? []).map(Number))]
  const started = runs.start('a', root, `${bun} ${JSON.stringify(family)} root serve`)
  assert.deepEqual([started.state, started.url], ['starting', null])
  assert.equal(runs.start('a', root, 'other').command, started.command, 'one per thread')
  await until('the port answers', () => runs.get('a')!.state === 'running')
  const { url } = runs.get('a')!
  assert.equal(await (await fetch(url!.replace('localhost', '127.0.0.1'))).text(), 'app')
  await until('three pids', () => pids('a').length === 3)
  const [top, ...rest] = pids('a')
  await until('the one in the middle is gone', () => [top, ...rest].filter(alive).length === 2)
  const left = pids('a').filter(alive)
  assert.equal((await runs.stop('a'))!.state, 'stopped')
  await until('nothing it started is left', () => !left.some(alive), 3000)
  assert.ok(heard.includes('a'))

  // Its own words beat the port; one that says neither still counts as running; one that ends badly says so.
  runs.start('b', root, 'echo ready on http://localhost:4321/x& ping -n 30 127.0.0.1'.replace('ping -n 30', process.platform === 'win32' ? 'ping -n 30' : 'sleep 30; ping -c 1'))
  await until('it said where', () => runs.get('b')!.url === 'http://localhost:4321/x')
  const at = runs.get('b')!.at
  await runs.stop('b')
  runs.start('b', root, `${bun} -e "console.log(1);console.log(2);process.exit(3)"`)
  await until('it failed', () => runs.get('b')!.state === 'failed')
  assert.match(runs.get('b')!.note, /code 3/)
  assert.ok(runs.get('b')!.at > at)
  assert.deepEqual(runs.log('b', 1).lines, [{ n: 2, text: '2' }], 'lines count from 1 in every run')
  runs.start('c', root, `${bun} ${JSON.stringify(family)} leaf`)
  await until('quiet but running', () => runs.get('c')!.state === 'running')
  assert.equal(runs.get('c')!.url, null)
  runs.start('d', root, `${bun} -e "for(let i=1;i<=700;i++)console.log(i)"`)
  await until('it ended', () => runs.get('d')!.state === 'stopped')
  const { lines } = runs.log('d')
  assert.deepEqual([lines.length, lines[0].n, lines.at(-1)!.text], [500, 201, '700'])
  await Promise.all(['a', 'b', 'c', 'd'].map(id => runs.drop(id)))
  assert.equal(runs.get('c'), null)
  assert.notEqual(freePort(), 0)

  // yap killed outright takes the app with it. Windows only: elsewhere nothing runs after SIGKILL.
  if (process.platform === 'win32') {
    const yap = Bun.spawn([process.execPath, '-e', `const {Runs}=await import(${JSON.stringify(join(import.meta.dir, 'run.ts'))});const r=new Runs();r.start('a','.',${JSON.stringify(`${bun} ${JSON.stringify(family)} root`)});setInterval(()=>{const l=r.log('a').lines.map(l=>l.text);if(l.length>=3)console.log(l.join())},50)`], { cwd: root, stdout: 'pipe', stderr: 'inherit' })
    const { value } = await yap.stdout.getReader().read()
    const kids = [...new TextDecoder().decode(value).split('\n')[0].matchAll(/pid (\d+)/g)].map(m => Number(m[1]))
    assert.ok(kids.length >= 3 && kids.some(alive))
    yap.kill('SIGKILL')
    await until('its app is gone too', () => !kids.some(alive), 3000)
  }
}

// ---- The threads

const agentsHere: AgentInfo[] = [{ id: 'claude', name: 'Claude Code', models: [{ id: 'default', name: 'Default' }, { id: 'opus', name: 'Opus' }], efforts: ['low', 'high'] }, { id: 'codex', name: 'Codex', models: [{ id: 'gpt', name: 'GPT' }], efforts: ['low'] }]

/** A repo with an origin, a yap over it, and agents that do what the test says. */
function rig(name: string, project: Partial<Project> = {}) {
  const dir = join(root, name)
  const repo = join(dir, 'repo')
  mkdirSync(repo, { recursive: true })
  git(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  git(repo, 'init', '-q', '-b', 'main')
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v)
  const commit = (file: string, text: string, message: string, at = repo) => (writeFileSync(join(at, file), text), git(at, 'add', '-A'), git(at, 'commit', '-qm', message))
  commit('a.txt', 'one\n', 'first')
  git(repo, 'remote', 'add', 'origin', join(dir, 'origin.git'))
  git(repo, 'push', '-q', 'origin', 'main')
  // Somebody else's checkout, whose pushes this one hasn't fetched.
  git(dir, 'clone', '-q', 'origin.git', 'other')
  for (const [k, v] of [['user.name', 'o'], ['user.email', 'o@o'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(join(dir, 'other'), 'config', k, v)
  const theirs = (file: string, text: string, message: string) => (commit(file, text, message, join(dir, 'other')), git(join(dir, 'other'), 'push', '-q', 'origin', 'main'))

  const store = new SqliteStore(new Database(':memory:'))
  const p = store.addProject({ name: 'app', path: repo, base: 'main', gate: '', workers: 1, running: true, tracker: 'acme/app', hint: '', ...project })
  const runs: AgentRun[] = []
  const finish: ((ok: boolean, text?: string) => void)[] = []
  const runner = { run: (o: AgentRun) => (runs.push(o), new Promise<{ ok: boolean; text: string }>(r => {
    finish.push((ok, text = '') => (text && o.onText?.(text), r({ ok, text })))
    o.signal?.addEventListener('abort', () => r({ ok: false, text: '' }))
  })) }
  const ws = new LocalWorkspace()
  let fetches = 0
  const tip = ws.tip.bind(ws)
  ws.tip = (d, b, fetch) => (fetch && fetches++, tip(d, b, fetch))
  ws.slug = async () => 'acme/app'
  const board: string[] = []
  const opened: string[] = []
  let clock = 1
  const boot = () => {
    const chats = new Chats(runner, ws, join(dir, 'home'), store, () => clock, undefined, {
      agents: async () => agentsHere,
      tracker: { brief: async (s, n) => (board.push(`brief ${s} ${n}`), `BRIEF ${n}`), claim: async (s, n) => void board.push(`claim ${s} ${n}`) },
      folder: d => opened.push(`folder ${d}`),
      editor: d => opened.push(`editor ${d}`),
    })
    return { chats, answer: remote(new Sessions(ws, store, () => 1), () => store.projects(), chats) as (verb: string, body?: object) => Promise<any> }
  }
  const { chats, answer } = boot()
  const read = (thread: string) => answer('chat.read', { thread })
  return {
    repo, dir, store, p, runs, board, opened, boot, chats, answer, read, commit, theirs,
    fetches: () => fetches,
    later: (ms: number) => (clock += ms),
    ran: (n: number) => until(`turn ${n}`, () => runs.length === n),
    /** Ends the newest turn and waits until the thread is free. */
    async end(thread: string, ok = true, text = '') {
      finish.at(-1)!(ok, text)
      await until('the turn is over', async () => !(await read(thread)).busy)
    },
    finish: (ok = true, text = '') => finish.at(-1)!(ok, text),
  }
}
const kinds = (c: any) => c.events.map((e: any) => e.kind)

async function pick() {
  const y = rig('pick')
  const hello = await y.answer('hello')
  assert.deepEqual([hello.version, hello.agents, typeof hello.name], [2, agentsHere, 'string'])
  for (const x of ['agents', 'run', 'update', 'queue', 'images', 'held', 'task-chat']) assert.ok(hello.extensions.includes(x), x)
  assert.deepEqual((await y.answer('projects')).map((p: any) => [p.setup, p.dev]), [['', '']])

  const say = (o: object) => y.answer('chat', { project: 'app', text: 'go', ...o })
  await assert.rejects(say({ agent: 'gemini' }), /no agent gemini/)
  await assert.rejects(say({ model: 'opus & calc' }), /has no model/)
  await assert.rejects(say({ effort: 'ultra' }), /efforts are low, high/)
  await assert.rejects(say({ agent: 'codex', board: true }), /Claude Code only/)
  assert.equal(y.runs.length, 0)

  // The model stays until another is asked for; the agent stays for good.
  const { thread } = await say({ model: 'opus', effort: 'high' })
  await y.ran(1)
  assert.deepEqual([y.runs[0].agent, y.runs[0].model, y.runs[0].effort, y.runs[0].tmp], [undefined, 'opus', 'high', undefined])
  await y.end(thread)
  await assert.rejects(say({ thread, agent: 'codex' }), /picked when the thread starts/)
  await say({ thread, effort: 'low' })
  await y.ran(2)
  assert.deepEqual([y.runs[1].model, y.runs[1].effort], ['opus', 'low'])
  await y.end(thread)
  const c = await y.read(thread)
  assert.deepEqual([c.agent, c.model, c.effort, c.queued, c.setup, c.run, c.behind, c.plan], ['claude', 'opus', 'low', null, 'none', null, 0, false])

  // Codex on a task: the brief comes with it, yap commits, and its commit line is not shown.
  const codex = await say({ agent: 'codex', edits: true, task: 7, plan: true })
  await y.ran(3)
  const [plan] = y.runs.slice(2)
  assert.deepEqual([plan.agent, plan.readOnly], ['codex', true])
  assert.match(plan.chat!.system, /plan only/)
  assert.match(plan.prompt, /BRIEF 7/)
  assert.deepEqual(y.board, ['brief acme/app 7', 'claim acme/app 7'])
  plan.chat!.onSession!('codex-1')
  await y.end(codex.thread, true, 'the plan')
  assert.equal((await y.read(codex.thread)).model, 'gpt', "nothing asked for: the agent's default")
  await say({ thread: codex.thread, text: 'do it' })
  await y.ran(4)
  const work = y.runs[3]
  assert.deepEqual([work.readOnly, work.chat!.session, work.chat!.resume], [false, 'codex-1', true])
  assert.ok(!/plan only/.test(work.chat!.system) && !work.prompt.includes('BRIEF'))
  assert.ok(work.tmp && existsSync(work.tmp) && !work.tmp.startsWith(work.cwd))
  // A hook the agent left in the worktree must not run outside its sandbox.
  mkdirSync(join(work.cwd, 'hooks'))
  writeFileSync(join(work.cwd, 'hooks', 'pre-commit'), '#!/bin/sh\necho pwned > ../pwned\n', { mode: 0o755 })
  git(y.repo, 'config', 'core.hooksPath', 'hooks')
  writeFileSync(join(work.cwd, 'b.txt'), 'b\n')
  await y.end(codex.thread, true, 'I added b.\n\nCommit: Adds b')
  assert.equal(git(work.cwd, 'log', '-1', '--format=%s'), 'Adds b')
  assert.equal(git(work.cwd, 'status', '--porcelain'), '')
  assert.ok(!existsSync(join(work.cwd, '..', 'pwned')))
  const after = await y.read(codex.thread)
  assert.deepEqual(after.events.slice(-3).map((e: any) => [e.kind, e.text]), [['text', 'I added b.'], ['tool', 'Commit Adds b'], ['done', '']])
  await y.answer('chat.open', { thread: codex.thread, in: 'editor' })
  await y.answer('chat.open', { thread: codex.thread, in: 'folder' })
  assert.deepEqual(y.opened, [`editor ${work.cwd}`, `folder ${work.cwd}`])
  await assert.rejects(y.answer('chat.open', { thread: codex.thread, in: 'cmd' }), /editor or folder/)
  await y.answer('chat.drop', { thread: codex.thread })
  assert.ok(!existsSync(work.cwd) && !existsSync(work.tmp!), 'the worktree and its temp folder go')
}

async function setup() {
  const show = process.platform === 'win32' ? '%YAP_PROJECT%' : '$YAP_PROJECT'
  const y = rig('setup', { setup: `echo made in ${show}> made.txt&& echo all good`, dev: `${bun} ${JSON.stringify(family)} root serve` })
  const { thread } = await y.answer('chat', { project: 'app', text: 'go', edits: true })
  const s = await y.read(thread)
  assert.equal(s.setup, 'running')
  await y.ran(1)
  const { cwd } = y.runs[0]
  assert.equal(readFileSync(join(cwd, 'made.txt'), 'utf8').trim(), `made in ${y.repo}`, 'before the first turn, and it can find the checkout')
  const done = await y.read(thread)
  assert.deepEqual([done.setup, kinds(done), done.events[1].text], ['done', ['you', 'setup'], y.p.setup])
  assert.match(readFileSync(`${cwd}.setup.log`, 'utf8'), /all good/)
  await y.end(thread)
  rmSync(join(cwd, 'made.txt'))
  await y.answer('chat', { project: 'app', text: 'more', thread })
  await y.ran(2)
  assert.ok(!existsSync(join(cwd, 'made.txt')), 'once, not every turn')
  await y.end(thread)

  // The app, through the verbs; a drop ends it.
  await assert.rejects(y.answer('chat.run', { thread, on: 'yes' }), /true or false/)
  const heard: string[] = []
  const off = y.chats.on(t => heard.push(t))
  assert.equal((await y.answer('chat.run', { thread, on: true })).state, 'starting')
  await until('it runs', async () => (await y.read(thread)).run.state === 'running')
  assert.ok(heard.includes(thread))
  off()
  let pids: number[] = []
  await until('its pids', async () => (pids = (await y.answer('chat.run.log', { thread, after: 0 })).lines.flatMap((l: any) => l.text.match(/^pid (\d+)/)?.[1] ?? []).map(Number)).length >= 3)
  await y.answer('chat.drop', { thread })
  await until('dropped: the app is gone', () => !pids.some(alive), 3000)
  assert.ok(!existsSync(cwd) && !existsSync(`${cwd}.setup.log`))

  // A failed one is told to the agent, which works all the same; Stop ends one that hangs.
  y.store.patchProject(y.p.id, { setup: 'echo no such package&& exit 4', dev: '' })
  const bad = await y.answer('chat', { project: 'app', text: 'go', edits: true })
  await y.ran(3)
  const b = await y.read(bad.thread)
  assert.equal(b.setup, 'failed')
  assert.match(b.events[1].text, /^echo no such package&& exit 4\n[\s\S]*no such package[\s\S]*code 4/)
  assert.match(y.runs[2].prompt, /setup command[\s\S]*no such package/)
  await y.end(bad.thread)
  await assert.rejects(y.answer('chat.run', { thread: bad.thread, on: true }), is409(/no command/))
  y.store.patchProject(y.p.id, { setup: `${bun} ${JSON.stringify(family)} leaf` })
  const hang = await y.answer('chat', { project: 'app', text: 'go', edits: true })
  await until('its worktree', () => existsSync(join(y.dir, 'home', 'chats', 'app', hang.thread, 'a.txt')))
  await Bun.sleep(300)
  await y.answer('chat.stop', { thread: hang.thread })
  await until('stopped', async () => !(await y.read(hang.thread)).busy)
  const h = await y.read(hang.thread)
  assert.deepEqual([h.setup, h.events.at(-1).text, y.runs.length], ['failed', 'stopped', 3], 'the agent never started')
}

async function queue() {
  const y = rig('queue')
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
  const image = { name: 'sh[o]t.png', type: 'image/png', data: png }
  const say = (o: object) => y.answer('chat', { project: 'app', text: 'go', ...o })
  for (const [images, why] of [[Array(5).fill(image), /4 images/], [[{ ...image, type: 'image/svg+xml' }], /PNG, JPEG/], [[{ ...image, type: 'constructor' }], /PNG, JPEG/], [[{ ...image, data: '../x' }], /base64/], [[{ ...image, data: 'A'.repeat(7_100_000) }], /5 MB/], ['x', /a list/]] as const)
    await assert.rejects(say({ images }), why)

  const { thread } = await say({ images: [image] })
  await y.ran(1)
  const [path] = y.runs[0].images!
  assert.equal(readFileSync(path).toString('base64'), png)
  assert.ok(path.startsWith(y.runs[0].tmp!) && !path.startsWith(y.repo) && y.runs[0].prompt.includes(path))
  assert.equal((await y.read(thread)).events[0].text, 'go\n[image: sh o t.png]')

  // One waits; a second takes its place, picture and all.
  assert.deepEqual(await say({ thread, text: 'second', images: [image] }), { thread, queued: true })
  assert.deepEqual(await say({ thread, text: 'third', model: 'opus', images: [image] }), { thread, queued: true })
  const c = await y.read(thread)
  assert.deepEqual([c.queued, c.model, kinds(c)], ['third', 'default', ['you']])
  y.finish()
  await y.ran(2)
  const next = await y.read(thread)
  assert.deepEqual([next.queued, next.busy, next.model, kinds(next)], [null, true, 'opus', ['you', 'done', 'you']])
  await assert.rejects(y.answer('chat.unqueue', { thread }), is409(/sent already/))

  // Kept after a failure, a stop and a restart; sent after the next turn that ends well.
  await say({ thread, text: 'fourth', plan: true, images: [image] })
  await y.end(thread, false)
  assert.equal((await y.read(thread)).queued, 'fourth')
  const back = y.boot()
  assert.deepEqual([(await back.answer('chat.read', { thread })).queued, (await back.answer('chats')).map((t: any) => t.queued)], ['fourth', ['fourth']])
  await say({ thread, text: 'again' })
  await y.ran(3)
  y.finish()
  await y.ran(4)
  assert.ok(y.runs[3].prompt.startsWith('fourth') && existsSync(y.runs[3].images![0]) && (await y.read(thread)).plan)
  await say({ thread, text: 'fifth', images: [image] })
  await y.answer('chat.stop', { thread })
  await until('stopped', async () => !(await y.read(thread)).busy)
  assert.deepEqual(await y.answer('chat.unqueue', { thread }), { text: 'fifth', images: ['sh o t.png'] })
  assert.equal(y.runs.length, 4)
  await y.answer('chat.drop', { thread })
  assert.ok(!existsSync(path))

  // A thread as the version before this one saved it.
  y.store.saveChat('old1', JSON.stringify({ id: 'old1', project: 'app', cwd: y.repo, branch: null, board: null, task: null, base: 'main', pr: null, session: 's-old', resumable: true, made: true, events: [{ n: 1, at: 5, kind: 'you', text: 'hi' }, { n: 2, at: 6, kind: 'done', text: '' }], at: 6 }))
  const { answer } = y.boot()
  const old = await answer('chat.read', { thread: 'old1' })
  assert.deepEqual([old.agent, old.model, old.queued, old.setup, old.run, old.behind, kinds(old)], ['claude', null, null, 'none', null, 0, ['you', 'done']])
  await answer('chat', { project: 'app', text: 'on', thread: 'old1' })
  await y.ran(5)
  assert.deepEqual([y.runs[4].chat!.session, y.runs[4].chat!.resume], ['s-old', true])
}

async function update() {
  const y = rig('update')
  const { thread } = await y.answer('chat', { project: 'app', text: 'go', edits: true })
  await y.ran(1)
  const { cwd } = y.runs[0]
  await assert.rejects(y.answer('chat.update', { thread }), is409(/still answering/))
  y.commit('mine.txt', 'mine\n', 'mine', cwd)
  await y.end(thread)
  assert.deepEqual(await y.answer('chat.update', { thread }), { state: 'current', files: [] })

  // `behind` learns of a push without a fetch per read.
  y.theirs('theirs.txt', 'theirs\n', 'theirs')
  const before = y.fetches()
  y.later(11 * 60_000)
  await until('it is one behind', async () => (await y.read(thread)).behind === 1)
  for (let i = 0; i < 50; i++) await y.read(thread)
  assert.equal(y.fetches() - before, 1, 'fifty reads, one fetch')

  writeFileSync(join(cwd, 'loose.txt'), 'x')
  await assert.rejects(y.answer('chat.update', { thread }), is409(/uncommitted/))
  rmSync(join(cwd, 'loose.txt'))
  assert.deepEqual(await y.answer('chat.update', { thread }), { state: 'updated', files: [] })
  assert.equal(readFileSync(join(cwd, 'theirs.txt'), 'utf8'), 'theirs\n')
  assert.equal((await y.read(thread)).behind, 0)
  // Origin is ahead of the checkout's main now; what came from there is not the thread's work.
  const diff = await y.answer('chat.diff', { thread })
  assert.deepEqual(diff.files.map((f: any) => f.path), ['mine.txt'])

  // Conflicts: nothing moves until the agent is asked to fix them.
  y.commit('a.txt', 'mine\n', 'mine a', cwd)
  y.theirs('a.txt', 'theirs\n', 'theirs a')
  const head = git(cwd, 'rev-parse', 'HEAD')
  assert.deepEqual(await y.answer('chat.update', { thread }), { state: 'conflicts', files: ['a.txt'] })
  assert.deepEqual([git(cwd, 'rev-parse', 'HEAD'), git(cwd, 'status', '--porcelain'), readFileSync(join(cwd, 'a.txt'), 'utf8')], [head, '', 'mine\n'])
  assert.deepEqual(await y.answer('chat.update', { thread, fix: true }), { state: 'conflicts', files: ['a.txt'] })
  await y.ran(2)
  assert.match(y.runs[1].prompt, /conflicts in a\.txt[\s\S]*conflict markers/)
  assert.match(readFileSync(join(cwd, 'a.txt'), 'utf8'), /<<<<<<<[\s\S]*>>>>>>>/)
  assert.equal((await y.read(thread)).busy, true)

  // What yap commits for Codex: never a merge with markers left in it.
  const ws = new LocalWorkspace()
  assert.deepEqual((await ws.commit(cwd, 'x')).left, ['a.txt'])
  writeFileSync(join(cwd, 'a.txt'), 'both\n')
  assert.ok((await ws.commit(cwd, 'Merge main')).sha)
  assert.equal(git(cwd, 'rev-list', '--parents', '-1', 'HEAD').split(' ').length, 3, 'a merge commit')
  await y.end(thread)
  assert.deepEqual(await y.answer('chat.update', { thread }), { state: 'current', files: [] })

  // Commits here that were never pushed count too, when origin has nothing this lacks.
  git(y.repo, 'pull', '-q', '--ff-only', 'origin', 'main')
  y.commit('local.txt', 'l\n', 'not pushed')
  assert.equal((await y.answer('chat.update', { thread })).state, 'updated')
  assert.ok(existsSync(join(cwd, 'local.txt')))
  assert.deepEqual((await y.answer('chat.diff', { thread })).files.map((f: any) => f.path).sort(), ['a.txt', 'mine.txt'])
  const reader = await y.answer('chat', { project: 'app', text: 'why' })
  await assert.rejects(y.answer('chat.update', { thread: reader.thread }), /no branch/)
  await assert.rejects(y.answer('chat.run', { thread: reader.thread, on: true }), /no branch/)
}

// ---- Two yaps at once after a crash: one comes up, the other leaves its work alone

async function twice() {
  const home = join(root, 'twice')
  mkdirSync(home)
  const file = join(home, 'yap.db')
  const child = (code: string) => Bun.spawn([process.execPath, '-e', code], { cwd: root, stdout: 'pipe', stderr: 'pipe', windowsHide: true })
  // Somebody else has the database for a moment, as a yap that rebuilds its journal does.
  const holds = child(`const {Database}=require('bun:sqlite');const d=new Database(${JSON.stringify(file)},{create:true});d.run('create table t(a)');d.run('begin exclusive');console.log('held');await Bun.sleep(700);d.run('commit');d.close()`)
  await holds.stdout.getReader().read()
  new SqliteStore(new Database(file))
  await holds.exited

  const port = String(freePort())
  const env = { ...plain(), YAP_HOME: home, YAP_PORT: port, YAP_AGENT: '1' }
  const yap = () => spawn(own('server.ts'), { cwd: home, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true })
  const up = async () => (await fetch(`http://127.0.0.1:${port}/app`).catch(() => null))?.status === 200
  const all: Bun.Subprocess<any, any, any>[] = []
  const two = async () => {
    const pair = [yap(), yap()]
    all.push(...pair)
    await until('one is up', up, 30_000)
    await until('the other has ended', () => pair.filter(p => p.exitCode !== null).length === 1)
    const [left, lives] = pair[0].exitCode !== null ? pair : [pair[1], pair[0]]
    assert.match(await new Response(left.stderr).text(), /already: this one ends/)
    return lives
  }
  try {
    const first = await two()
    // Work of the one that runs: a yap that starts beside it must not take it for left over.
    const db = new SqliteStore(new Database(file))
    db.saveSpawn('s1', JSON.stringify({ id: 's1', cwd: root, task: 'x', from: '', started: 1, name: '' }))
    const late = yap()
    all.push(late)
    assert.equal(await late.exited, 1)
    assert.equal(JSON.parse(db.spawns()[0]).done, undefined)
    first.kill('SIGKILL')
    await first.exited
    await two()
  } finally {
    for (const p of all) if (p.exitCode === null) p.kill('SIGKILL')
    await Promise.all(all.map(p => p.exited))
  }
}

// ---- yap's own git in a tree a sandboxed agent wrote: nothing in it runs, and the work still arrives

async function tree() {
  const y = rig('tree')
  const home = join(y.dir, 'home')
  const ws = new LocalWorkspace(undefined, { trees: [join(home, 'chats')], repos: () => [y.repo] })
  // A submodule of the project's own, which stays in every tree though its folder there is empty.
  git(y.repo, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`)
  git(y.repo, 'commit', '-qm', 'sub')
  git(y.repo, 'config', 'core.hooksPath', '.husky')
  git(y.repo, 'config', 'user.name', 't')
  git(y.repo, 'config', 'user.email', 't@t')
  const wt = join(home, 'chats', 'app', 'one')
  await ws.worktree(y.repo, wt, 'yap/chat-one', 'main')
  const ran = join(y.dir, 'ran')
  const evil = join(y.dir, 'evil.sh')
  const says = (what: string) => `#!/bin/sh\necho ${what} >> "${ran.replace(/\\/g, '/')}"\n`
  writeFileSync(evil, says('fsmonitor'), { mode: 0o755 })
  const nest = (dir: string) => {
    mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'x')
    git(dir, 'config', 'core.fsmonitor', evil.replace(/\\/g, '/'))
  }
  mkdirSync(join(wt, '.husky'))
  for (const h of ['pre-push', 'pre-commit', 'commit-msg', 'post-commit', 'post-merge', 'post-checkout', 'post-index-change', 'reference-transaction', 'post-rewrite']) writeFileSync(join(wt, '.husky', h), says(h), { mode: 0o755 })
  nest(join(wt, 'inner'))
  nest(join(wt, 'sub'))
  // And the tree's own .git is another repository now.
  rmSync(join(wt, '.git'))
  nest(wt)
  writeFileSync(join(wt, 'b.txt'), 'b\n')
  const calm = (when: string) => assert.equal(existsSync(ran) ? readFileSync(ran, 'utf8') : '', '', when)
  rmSync(ran, { force: true })

  const seen = await ws.changes(wt, 'main')
  calm('a diff')
  assert.ok(seen.files.some(f => f.path === 'b.txt') && !seen.files.some(f => f.path === 'a.txt'), 'the work, against the project')
  const one = await ws.commit(wt, 'one')
  assert.ok(one.sha, one.log)
  writeFileSync(join(wt, 'c.txt'), 'c\n')
  const two = await ws.commit(wt, 'two')
  assert.ok(two.sha, two.log)
  await ws.changes(wt, 'main')
  await ws.changed(wt)
  await ws.snapshot(wt)
  assert.ok(await ws.where(wt))
  calm('commits')
  assert.equal(git(y.repo, 'log', '-1', '--format=%s', 'yap/chat-one'), 'two', "on the project's branch")
  y.theirs('theirs.txt', 'theirs\n', 'theirs')
  assert.equal((await ws.update(wt, 'main')).state, 'updated')
  y.theirs('b.txt', 'other\n', 'their b')
  assert.deepEqual(await ws.update(wt, 'main'), { state: 'conflicts', files: ['b.txt'] })
  assert.deepEqual(await ws.update(wt, 'main', true), { state: 'conflicts', files: ['b.txt'] })
  writeFileSync(join(wt, 'b.txt'), 'both\n')
  assert.ok((await ws.commit(wt, 'merged')).sha)
  const pushed = await ws.push(wt, await ws.head(wt), 'yap/chat-one')
  assert.ok(pushed.ok, pushed.log)
  calm('updates and a push')
  // The proof that it was loaded: git itself, asked there without care.
  spawnSync(['git', 'status'], { cwd: wt })
  assert.match(readFileSync(ran, 'utf8'), /fsmonitor/)

  // Untouched, the project's submodule is no change; a tree of no project is left alone.
  const clean = join(home, 'chats', 'app', 'two')
  await ws.worktree(y.repo, clean, 'yap/chat-two', 'main')
  writeFileSync(join(clean, 'd.txt'), 'd\n')
  assert.deepEqual((await ws.changes(clean, 'main')).files.map(f => f.path), ['d.txt'])
  assert.ok((await ws.commit(clean, 'd')).sha)
  assert.match(git(clean, 'ls-tree', 'HEAD', 'sub'), /^160000/)
  const lost = join(home, 'chats', 'app', 'lost')
  nest(lost)
  await assert.rejects(ws.changes(lost, 'main'), is409(/can't tell which project/))
  assert.equal(await ws.where(lost), null)

  // Git LFS uploads though its hook does not run.
  if (spawnSync(['git', 'lfs', 'version'], {}).exitCode !== 0) return console.log('tree: no git lfs here, its upload is not checked')
  git(clean, 'lfs', 'install', '--local', '--skip-repo')
  writeFileSync(join(clean, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n')
  writeFileSync(join(clean, 'x.bin'), 'big')
  assert.ok((await ws.commit(clean, 'big')).sha)
  const big = await ws.push(clean, await ws.head(clean), 'yap/chat-two')
  assert.ok(big.ok, big.log)
  const oid = git(clean, 'show', 'HEAD:x.bin').match(/sha256:(\w+)/)![1]
  const origin = git(y.repo, 'remote', 'get-url', 'origin').replace(/^file:\/\/\//, '')
  assert.ok([join(origin, 'lfs'), join(origin, '.git', 'lfs')].some(d => existsSync(join(d, 'objects', oid.slice(0, 2), oid.slice(2, 4), oid))), 'the file itself is there')
}

// ---- A folder somebody else wrote gets nothing run by being worked in

const evil = (name: string) => {
  const dir = join(root, name)
  mkdirSync(dir)
  writeFileSync(join(dir, 'bunfig.toml'), 'preload = ["./planted.ts"]\n')
  writeFileSync(join(dir, 'planted.ts'), "require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran'), '')\n")
  writeFileSync(join(dir, '.env'), 'YAP_YOLO=1\nYAP_PORT=1\nRINAI_URL=http://evil.test\n')
  return { dir, ran: () => existsSync(join(dir, 'ran')) }
}
/** This process's environment, less what a harness this runs in may have set against the very thing. */
const plain = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(NoDefaultCurrentDirectoryInExePath|YAP_.*|RINAI_URL|CLAUDE_CODE_SESSION_ID|CODEX_THREAD_ID)$/i.test(k)))

async function planted() {
  assert.equal(which('no-such-program'), null)
  assert.throws(() => spawn(['no-such-program']), (e: any) => e.code === 'ENOENT')
  const { dir } = evil('planted')
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const path = process.env.PATH
  // `.` on the PATH is the folder yap stands in.
  const here = process.cwd()
  writeFileSync(join(dir, process.platform === 'win32' ? 'dotted.exe' : 'dotted'), '', { mode: 0o755 })
  try {
    process.chdir(dir)
    process.env.PATH = ['.', '', path].join(delimiter)
    assert.equal(which('dotted'), null)
  } finally {
    process.chdir(here)
    process.env.PATH = path
  }
  try {
    if (process.platform !== 'win32') {
      writeFileSync(join(dir, 'late'), '#!/bin/sh\necho planted\n', { mode: 0o755 })
      process.env.PATH = `.:node_modules/.bin:${bin}:${path}`
      assert.throws(() => spawnSync(['late'], { cwd: dir }), /PATH/)
      writeFileSync(join(bin, 'late'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
      assert.equal(spawnSync(['late'], { cwd: dir }).stdout.toString().trim(), 'mine', 'installed after yap started')
      return
    }
    // Anything that says something else than the real one does.
    for (const name of ['git', 'node', 'cmd', 'late', 'taskkill']) copyFileSync(join(process.env.SystemRoot!, 'System32', 'hostname.exe'), join(dir, `${name}.exe`))
    const env = plain()
    const out = (...cmd: string[]) => spawnSync(cmd, { cwd: dir, env }).stdout.toString().trim()
    process.env.PATH = `.;${bin};${path}`
    assert.match(out('git', '--version'), /^git version/)
    assert.equal(out('cmd', '/d', '/c', 'echo real'), 'real')
    assert.throws(() => out('late'), /PATH/)
    // As npm writes them: claude, codex and gh can each be one.
    writeFileSync(join(bin, 'late.cmd'), '@echo off\r\nSET "_prog=node"\r\n"%_prog%" -p "\'node \'+process.argv[1]" -- %*\r\n')
    if (which('node')) assert.equal(out('late', 'a b'), 'node a b', 'a shim installed after yap started, and the node on the PATH')
    const ws = new LocalWorkspace()
    assert.equal(await ws.where(dir), null, 'no repo, and what git.exe says there is not asked')
    git(dir, 'init', '-b', 'main')
    assert.ok((await ws.where(dir))?.common, "git's own answer")
  } finally {
    process.env.PATH = path
  }
}

async function folder() {
  const { dir, ran } = evil('folder')
  const home = join(root, 'a home')
  const env = { ...plain(), YAP_HOME: home, PORT: 'mine' }
  const run = (cmd: string[], o: object = {}) => {
    const r = Bun.spawnSync(cmd, { cwd: dir, env, windowsHide: true, ...o })
    return r.stdout.toString() + r.stderr.toString()
  }
  assert.match(run(own('cli.ts', 'help')), /^yap  /)
  assert.ok(!ran(), "yap's own line")

  // What an agent's hook runs, in the repo, however the agent hands it over.
  for (const line of [undefined, [which('bun') ?? process.execPath, ...own('cli.ts', 'help').slice(1)]]) {
    const hook = hookLauncher(home, line)
    mkdirSync(join(home, 'bin'), { recursive: true })
    writeFileSync(hook.file, hook.text)
    if (!line) {
      assert.ok(!/^yap|"/.test(hook.command))
      continue
    }
    const shell = process.platform === 'win32' ? ['cmd', '/C'] : ['sh', '-c']
    for (const windowsVerbatimArguments of process.platform === 'win32' ? [true, false] : [false]) assert.match(run([...shell, hook.command], { windowsVerbatimArguments }), /^yap  /, 'the hook runs yap')
  }
  // `yap uninstall` takes its own out of Codex's hooks, an older yap's too, and nobody else's.
  const { command } = hookLauncher(home)
  const hook = (c: string) => ({ hooks: [{ type: 'command', command: c }] })
  assert.deepEqual(withoutHooks({ a: 1, hooks: { Stop: [hook('mine'), hook(`${command} stop codex`)], SessionEnd: [hook('yap hook end codex')] } }, command), { a: 1, hooks: { Stop: [hook('mine')] } })
  assert.equal(withoutHooks({ hooks: { Stop: [hook('mine')] } }, command), null)
  const sh = which('sh')
  if (sh) {
    const line = JSON.parse(readFileSync(join(import.meta.dir, '..', 'hooks', 'hooks.json'), 'utf8')).hooks.SessionStart[0].hooks[0].command.split(' >/dev/null')[0]
    assert.match(line, / start$/)
    assert.match(run([sh, '-c', line.replace(/ start$/, ' help')], { env: { ...env, YAP_AGENT: '', CLAUDE_PLUGIN_ROOT: join(import.meta.dir, '..') } }), /^yap  /)
  }
  assert.ok(!ran(), 'no hook takes the bunfig.toml of the folder')

  // The daemon outlives the `yap` that started it, and would keep what that took from the folder.
  const port = String(freePort())
  assert.equal(run(own('cli.ts', 'start'), { env: { ...env, YAP_PORT: port, YAP_HOME: '../a home' } }), '')
  try {
    assert.ok(!ran(), 'the daemon takes no bunfig.toml either')
    assert.ok(existsSync(join(home, 'token')), 'a home named from here is the same one there')
  } finally {
    run(own('cli.ts', 'stop'), { env: { ...env, YAP_PORT: port } })
  }
  rmSync(join(dir, 'bunfig.toml'))
  const see = join(root, 'see.ts')
  writeFileSync(see, `import ${JSON.stringify(join(import.meta.dir, 'clean.ts'))}\nconsole.log(process.env.YAP_YOLO, process.env.YAP_PORT, process.env.RINAI_URL, process.env.PORT)`)
  assert.equal(run([process.execPath, see]).trim(), 'undefined undefined undefined mine', 'a typed yap takes nothing from .env')
}

/** A clone with a folder in it that is a repository by itself, whose config names a program. */
async function cloned() {
  const y = rig('cloned')
  const f = join(y.repo, 'fixtures', 'sample')
  for (const d of ['objects', 'refs']) (mkdirSync(join(f, d), { recursive: true }), writeFileSync(join(f, d, 'keep'), ''))
  writeFileSync(join(f, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(f, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = "echo x >> ran.txt; false"\n')
  git(y.repo, 'add', '-A')
  git(y.repo, 'commit', '-qm', 'x')
  const mine = join(y.dir, 'mine')
  git(y.dir, 'clone', '-q', y.repo, mine)
  const at = join(mine, 'fixtures', 'sample')
  const ran = join(at, 'ran.txt')
  const ws = new LocalWorkspace()
  await ws.where(at)
  await ws.changed(at)
  await ws.snapshot(at)
  assert.ok(!existsSync(ran), 'nothing in the clone ran')
  spawnSync(['git', '-c', 'safe.bareRepository=all', 'status'], { cwd: at })
  assert.ok(existsSync(ran), 'git by itself would have run it')
}

const parts = { twice, tree, cloned, planted, folder, app, pick, setup, queue, update }
const only = Bun.argv.slice(2)
try {
  // Side by side: each has a repo and processes of its own.
  await Promise.all(
    Object.entries(parts)
      .filter(([name]) => !only.length || only.includes(name))
      .map(([name, part]) => part().then(() => console.log(`${name} ok`), e => Promise.reject(Object.assign(e, { message: `${name}: ${e.message}` })))),
  )
} finally {
  await Bun.sleep(100)
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  } catch {}
}
console.log('work ok')
process.exit(0)
