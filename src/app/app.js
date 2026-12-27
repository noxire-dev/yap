import { h, memo, patch, sliding } from './dom.js'
import { glyph, mark, state as shape } from './glyphs.js'
import { prose } from './words.js'

const query = new URLSearchParams(location.search)
const demo = query.has('demo') ? await import('./demo.js').then(m => m.play(query.get('demo'))) : null
const root = document.getElementById('app')

// ---- What the page knows

/** `data`: /api/app's answer, the last one there was. `line`: 'loading' | 'on' | 'off' (yap has stopped) | 'out' (not signed in). */
const s = { data: null, line: 'loading', at: 'now', open: null, one: null, gone: false, only: null, offer: null, adding: null, toast: null, sure: null, busy: new Set(), edits: {}, steps: new Set() }
/** What was typed and not sent, so looking elsewhere loses nothing. */
const drafts = new Map()
const wide = matchMedia('(min-width:760px)')

// What signs this page in: `<until>.<id>.<key>`, for the ticket it was opened with. The key signs and is never sent.
const bytes = text => new TextEncoder().encode(text)
async function signed(method, path) {
  const [until, id, key] = (localStorage.getItem('yap') ?? '').split('.')
  if (!key) return ''
  const at = Date.now()
  const mac = await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', bytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), bytes(`${at} ${method} ${path.split('?')[0]}`))
  return `${until}.${id}.${at}.${btoa(String.fromCharCode(...new Uint8Array(mac))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')}`
}
async function enter(ticket) {
  const { key } = await fetch('/api/app/enter', { method: 'POST', body: JSON.stringify({ ticket }) }).then(r => r.json()).catch(() => ({}))
  if (key) localStorage.setItem('yap', key)
}

async function call(method, path, body) {
  if (demo) return demo.call(method, path, body)
  const page = await signed(method, `/api/${path}`)
  const res = await fetch(`/api/${path}`, { method, headers: { 'x-yap-page': page, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }).catch(() => {
    throw new Error("yap isn't answering.")
  })
  if (res.status === 403) {
    s.line = 'out'
    draw()
    throw new Error('This window is no longer signed in.')
  }
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(out.error ?? 'That did not work.'), { status: res.status })
  return out
}

/** Runs what a button asks for: the button waits, and trouble is said. True when it worked. */
async function act(name, fn) {
  if (s.busy.has(name)) return false
  s.busy.add(name)
  s.sure = null
  draw()
  try {
    await fn()
    return true
  } catch (e) {
    say(e.message, true)
    return false
  } finally {
    s.busy.delete(name)
    draw()
  }
}

let hush
function say(text, bad = false) {
  s.toast = { text, bad }
  clearTimeout(hush)
  if (!bad) hush = setTimeout(() => ((s.toast = null), draw()), 5000)
  draw()
}

// ---- Keeping up with yap

let reading = false, again = false
async function refresh() {
  if (reading) return void (again = true)
  reading = true
  try {
    const was = s.data?.browsers.length
    s.data = await call('GET', 'app')
    back()
    if (s.offer && was !== undefined && s.data.browsers.length > was) {
      const b = [...s.data.browsers].sort((x, y) => y.at - x.at)[0]
      s.offer = null
      say(`${b.name} is connected.`)
    }
    if (wide.matches && s.at === 'now' && !s.open && s.data.agents[0]) open(first(), false)
    if (wide.matches && s.at === 'projects' && !s.open && s.data.projects[0]) s.open = { id: s.data.projects[0].id }
    await readOne()
  } catch {
    if (s.line === 'loading') s.line = 'off'
  } finally {
    reading = false
    draw()
    if (again) (again = false), refresh()
  }
}

async function readOne() {
  const o = s.open
  if (s.at !== 'now' || !o) return
  const same = s.one && s.one.id === o.id && s.one.kind === o.kind
  try {
    const got = await call('GET', `agents/${o.kind}/${encodeURIComponent(o.id)}?after=${same ? (s.one.events.at(-1)?.n ?? 0) : 0}`)
    if (s.open !== o) return
    s.one = { ...got, events: same ? [...s.one.events, ...got.events] : got.events }
    s.gone = false
  } catch (e) {
    if (s.open === o && e.status === 404) s.gone = true
  }
}

async function listen() {
  if (demo) return demo.listen(refresh, l => ((s.line = l), draw()))
  // It can carry no header.
  const es = new EventSource(`/api/stream?page=${await signed('GET', '/api/stream')}`)
  es.onmessage = refresh
  es.onerror = () => {
    es.close()
    lost()
    if (s.line !== 'out') setTimeout(listen, 1200)
  }
}

// A restart takes a second or two: a word about it first, and the whole window only when yap stays away.
let away
function lost() {
  if (s.line !== 'on' || away) return
  if (!s.quit) say("yap isn't answering. Trying again.", true)
  away = setTimeout(() => ((s.line = 'off'), (s.toast = null), draw()), s.quit ? 0 : 5000)
}
function back() {
  if (away) clearTimeout(away), (away = undefined), (s.toast = null)
  s.quit = false
  s.line = 'on'
}

// ---- Getting around

// The address carries the place, replaced and never added to: a window with one page in its past may close itself.
const keep = () => history.replaceState(null, '', `${location.pathname}${location.search}#${s.at}${s.open ? `/${s.open.kind ? `${s.open.kind}/` : ''}${s.open.id}` : ''}`)

function go(at) {
  Object.assign(s, { at, open: null, one: null, gone: false, sure: null, adding: null })
  if (wide.matches && at === 'now' && s.data?.agents[0]) return open(first())
  if (wide.matches && at === 'projects' && s.data?.projects[0]) s.open = { id: s.data.projects[0].id }
  keep()
  draw()
  root.querySelector('.list .scroll')?.scrollTo(0, 0)
}

// With room for one beside the list: one that doesn't ask, since a question is answered in the list.
const first = () => s.data.agents.find(a => a.state !== 'waiting') ?? s.data.agents[0]

function open(a, now = true) {
  if (s.open?.id !== a.id) s.one = null
  Object.assign(s, { at: 'now', open: { kind: a.kind, id: a.id }, gone: false, sure: null })
  keep()
  if (now) draw(), readOne().then(() => (draw(), bottom()))
}

const bottom = () => {
  const log = root.querySelector('.log')
  if (log) log.scrollTop = log.scrollHeight
}

// ---- Small pieces

const now = () => demo?.now ?? Date.now()
function age(at) {
  const m = Math.floor((now() - at) / 60_000)
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}
const ago = at => (age(at) === 'now' ? 'just now' : `${age(at)} ago`)
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`

// Six hues clear of the states' own. A project keeps its one everywhere, and the first six never share.
const HUES = ['#7CC7EE', '#5FCFC6', '#EE9ACB', '#D9D06A', '#8FB0FF', '#D3B48C']
const hue = name => HUES[(s.data.projects.find(p => p.name === name)?.id ?? [...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 7)) % HUES.length]
const swatch = name => h('i', { class: 'swatch', hue: hue(name) })
/** A path as a person says it: from their own folder. */
const short = path => path.replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+(?=[\\/])/, '~')
const where = name => h('span', { class: 'where' }, swatch(name), h('span', { class: 'cut' }, name))

const button = (label, on, o = {}) =>
  h('button', { type: 'button', class: `btn ${o.cls ?? ''}`, onclick: on, disabled: o.off || s.busy.has(o.name), title: o.title, 'aria-label': o.label, key: o.key }, o.icon && glyph(o.icon), label && h('span', null, label))

/** Asks once more in its own place before it does what can't be undone. The button keeps its size. */
function twice(name, label, sure, on, o = {}) {
  const armed = s.sure === name
  return h('button', {
    type: 'button', class: `btn two ${armed ? 'sure' : ''} ${o.cls ?? ''}`, disabled: o.off || s.busy.has(name),
    onclick: () => (armed ? on() : ((s.sure = name), draw(), setTimeout(() => s.sure === name && ((s.sure = null), draw()), 5000))),
    onblur: () => armed && ((s.sure = null), draw()),
  }, o.icon && !armed && glyph(o.icon), h('span', null, armed ? sure : label))
}

/** A field and its button. Enter sends, Shift+Enter is a new line. */
function writer(key, hint, label, send, off = false) {
  const go = async e => {
    const field = e.currentTarget.closest('.write').querySelector('textarea')
    const text = field.value.trim()
    if (!text) return field.focus()
    if (await act(key, () => send(text))) {
      field.value = ''
      drafts.delete(key)
      field.focus()
      draw()
    }
  }
  return h('div', { class: 'write', key: `w${key}` },
    h('textarea', {
      rows: 1, value: drafts.get(key) ?? '', placeholder: hint, 'aria-label': hint, disabled: off,
      oninput: e => drafts.set(key, e.target.value),
      onkeydown: e => e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.preventDefault(), go(e)),
    }),
    button(label, go, { cls: 'main', name: key, off }))
}

const STATES = { waiting: 'Waiting', failed: 'Failed', working: 'Working', idle: 'Idle', done: 'Done' }
const GROUPS = { waiting: 'Waiting for you', failed: 'Failed', working: 'Working', idle: 'Idle', done: 'Done' }
const KINDS = { chat: 'From Rinai', spawn: 'In the background', session: 'In your terminal' }

// ---- Now

const strip = (bold, rest, st = 'failed') => h('div', { class: 'strip', role: 'status', key: 'strip' }, shape(st), h('div', null, h('b', null, bold), ' ', rest))

function lineDown() {
  const { line } = s.data
  return line.relay && !line.connected && strip("Can't reach Rinai.", 'Agents here carry on. Your browsers see them again when the line is back.')
}

const answer = (a, q) => text => call('POST', `agents/${a.kind}/${encodeURIComponent(a.id)}/say`, { text, re: q.id }).then(async () => {
  await refresh()
  say('Answered.')
})

// Open beside the list, its question and its field are there.
const shown = a => wide.matches && s.open?.id === a.id

const asking = a =>
  h('section', { class: 'ask', key: a.kind + a.id, 'data-slide': '' },
    h('button', { type: 'button', class: 'top', onclick: () => open(a), 'aria-label': `Open ${a.name}` }, shape('waiting'), h('span', { class: 'cut' }, a.name), h('span', { class: 'mono when' }, age(a.at)), glyph('go')),
    a.asks.map((q, i) => h('div', { class: 'body', key: q.id }, i === 0 && h('div', { class: 'from' }, where(a.project)), h('div', { class: 'q' }, q.text), !shown(a) && writer(q.id, 'Your answer', 'Answer', answer(a, q)))))

const row = a =>
  h('button', { type: 'button', class: `row ${a.state}`, key: a.kind + a.id, 'data-slide': '', onclick: () => open(a), 'aria-current': s.open?.id === a.id && wide.matches && 'true', title: a.name.length > 34 ? a.name : null },
    shape(a.state), h('span', { class: 'name cut' }, a.name), h('span', { class: 'mono when' }, age(a.at)),
    h('span', { class: 'sub' }, where(a.project), h('span', { class: 'cut' }, a.doing || KINDS[a.kind])))

function nowList() {
  const all = s.data.agents
  const count = Object.fromEntries(Object.keys(STATES).map(k => [k, all.filter(a => a.state === k).length]))
  if (s.only && !count[s.only]) s.only = null
  return [
    h('div', { class: 'tally', key: 'tally' }, Object.entries(STATES).map(([k, label]) =>
      h('button', { type: 'button', class: `cell ${k} ${count[k] ? '' : 'none'}`, disabled: !count[k], 'aria-pressed': String(s.only === k), title: count[k] ? (s.only === k ? 'Show all' : `Only ${label.toLowerCase()}`) : null, onclick: () => ((s.only = s.only === k ? null : k), draw(), root.querySelector('.list .scroll').scrollTo(0, 0)) },
        h('span', { class: 'n' }, shape(k), String(count[k])), label))),
    lineDown(),
    h('div', { class: 'scroll', key: 'agents' }, all.length
      ? Object.keys(STATES).filter(k => count[k] && (!s.only || s.only === k)).flatMap(k => [k !== 'waiting' && h('h2', { class: 'group', key: k }, GROUPS[k]), ...all.filter(a => a.state === k).map(k === 'waiting' ? asking : row)])
      : nothing(), h('div', { key: 'end', class: 'group' })),
  ]
}

function nothing() {
  const { projects, browsers } = s.data
  const ready = projects.length && browsers.length
  const step = (done, title, text, label, on) => h('div', null, h('div', null, h('b', null, title), h('span', { class: 'dim' }, text)), done ? h('span', { class: 'ok' }, glyph('tick'), 'Done') : button(label, on, { cls: 'main' }))
  return h('div', { class: 'empty', key: 'empty' }, mark(),
    ready
      ? h('div', null, h('h2', null, 'No agents right now'), h('p', null, 'Start one from a task in Rinai, or in your terminal. It shows up here.'))
      : h('div', null, h('h2', null, 'Every agent on this computer, in one place'), h('p', null, 'What it does, what it asks, and a way to stop it.')),
    ready
      ? button('Open Rinai', () => act('rinai', () => call('POST', 'app/browse', { url: 'https://rinai.dev' })), { cls: 'main big', icon: 'out', name: 'rinai' })
      : h('div', { class: 'todo' },
          step(projects.length, 'Add a project', 'A folder agents may work in', 'Choose', () => (go('projects'), add())),
          step(browsers.length, 'Connect a browser', 'To start agents from Rinai', 'Connect', () => (go('browsers'), s.busy.has('offer') || connect()))))
}

// ---- One agent

/** What it said, with runs of steps folded to their last few. */
function log(a) {
  const out = []
  let steps = []
  const flush = last => {
    if (!steps.length) return
    const id = `${a.id}:${steps[0].n}`, all = s.steps.has(id), shown = all || steps.length < 7 ? steps : steps.slice(last ? -5 : -2)
    const hidden = steps.length - shown.length
    const mine = steps
    out.push(memo(`s${steps[0].n}`, `${steps.at(-1).n}.${shown.length}`, () =>
      h('div', { class: 'steps' }, (hidden > 0 || all) && h('button', { type: 'button', onclick: () => ((all ? s.steps.delete(id) : s.steps.add(id)), draw()) }, all ? 'Show fewer' : `${hidden} earlier steps`),
        mine.slice(-shown.length).map(e => {
          const [, verb, rest] = /^(\S+)\s?([\s\S]*)$/.exec(e.text) ?? [, e.text, '']
          return h('div', { class: 'mono cut', title: e.text }, h('b', null, verb), ' ', rest)
        }))))
    steps = []
  }
  for (const e of a.events) {
    if (e.kind === 'tool') {
      steps.push(e)
      continue
    }
    if (e.kind === 'done') continue
    flush(false)
    out.push(memo(`e${e.n}`, e.kind, () =>
      e.kind === 'you' ? h('div', { class: `you ${e.text.length > 700 ? 'long' : ''}` }, e.text)
      : e.kind === 'text' ? h('div', { class: 'prose' }, prose(e.text))
      : e.text === 'stopped' ? h('div', { class: 'dim' }, 'You stopped it here.')
      : e.kind === 'setup' ? h('div', { class: 'steps' }, h('div', { class: 'mono' }, e.text))
      : h('div', { class: 'oops' }, shape('failed'), h('div', null, e.text || 'It ended with an error.'))))
  }
  flush(true)
  return out
}

function agentPane() {
  const o = s.open
  if (!o) return h('div', { class: 'quiet' }, mark(), s.data.agents.length ? 'Pick an agent to read it' : 'Nothing to read yet')
  const back = button('', () => go('now'), { cls: 'square back', icon: 'back', label: 'Back to the list' })
  const a = s.one?.id === o.id ? { ...s.one, ...s.data.agents.find(x => x.id === o.id && x.kind === o.kind) } : null
  if (!a || s.gone)
    return [h('div', { class: 'who', key: 'who' }, h('div', { class: 'title' }, back, h('h2', null, s.gone ? 'This agent is gone' : (s.data.agents.find(x => x.id === o.id)?.name ?? ''))),
      s.gone && h('p', { class: 'dim' }, 'It ended more than a day ago, or its window was closed.'))]
  const path = `agents/${a.kind}/${encodeURIComponent(a.id)}`
  const stop = () => act('stop', () => call('POST', `${path}/stop`).then(refresh))
  const send = text => call('POST', `${path}/say`, { text }).then(async () => {
    await refresh()
    if (a.kind !== 'chat') say(a.state === 'working' ? 'Sent. It reads it at its next step.' : 'Sent.')
    bottom()
  })
  const hint = a.kind === 'session' ? 'It reads this at its next step, as a message.'
    : a.kind === 'spawn' ? 'It reads this at its next step.'
    : a.queued ? `Next, when this turn ends: ${a.queued}`
    : a.can.stop ? 'It reads this when this turn ends.' : ''
  return [
    h('header', { class: 'who', key: 'who' },
      h('div', { class: 'title' }, back, h('div', null, h('h2', { title: a.name }, a.name),
        h('div', { class: 'facts' }, h('span', { class: a.state }, shape(a.state), GROUPS[a.state]), h('span', null, where2(a.project)), a.task && h('span', { class: 'mono' }, `#${a.task}`), a.branch && h('span', { class: 'mono' }, h('span', { class: 'cut' }, a.branch)), !a.branch && h('span', null, KINDS[a.kind])))),
      h('div', { class: 'tools' },
        button('Folder', () => act('folder', () => call('POST', `${path}/folder`)), { icon: 'folder', name: 'folder', off: !a.can.folder }),
        a.pr && h('a', { class: 'btn pull', href: a.pr.url, target: '_blank', rel: 'noreferrer', role: 'button' }, glyph('pull'), `Pull request #${a.pr.number}`),
        a.run?.url && /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(a.run.url) && h('a', { class: 'btn', href: a.run.url, target: '_blank', rel: 'noreferrer' }, glyph('out'), 'Open app'),
        a.kind !== 'session' && (a.kind === 'spawn' ? twice('stop', 'Stop', 'Stop it?', stop, { icon: 'stop', cls: 'end', off: !a.can.stop }) : button('Stop', stop, { icon: 'stop', cls: 'end', name: 'stop', off: !a.can.stop })))),
    h('div', { class: 'log', key: `log${a.id}`, tabindex: 0, 'aria-label': 'What it said' },
      a.kind === 'session'
        ? [h('p', { class: 'dim', key: 'why' }, 'It talks to you in its own terminal. Here is what it changed.'), a.files.length ? h('div', { class: 'files', key: 'files' }, a.files.map(f => h('div', { class: 'mono' }, f))) : h('p', { key: 'none' }, 'Nothing yet.')]
        : log(a)),
    // What it asks takes the place of the plain reply: one field, and no doubt where an answer goes.
    a.asks.length > 0 && h('footer', { class: 'reply asks', key: `asks${a.id}` }, h('div', { class: 'asked' }, shape('waiting'), a.asks.length > 1 ? `It asks ${a.asks.length} things` : 'It asks'), a.asks.slice(0, 1).map(q => [h('div', { class: 'q', key: `t${q.id}` }, q.text), writer(q.id, 'Your answer', 'Answer', answer(a, q))])),
    !a.asks.length && a.can.say && h('footer', { class: 'reply', key: `reply${a.id}` }, writer(`say${a.id}`, a.kind === 'chat' ? 'Reply' : 'Message it', 'Send', send), hint && h('div', { class: 'hint cut' }, hint)),
  ]
}
const where2 = name => [swatch(name), h('span', { class: 'cut' }, name)]

// ---- Projects

const add = () => ((s.adding = { path: '', init: null }), draw(), root.querySelector('.addbox .input')?.focus())
const pickFolder = () => act('pick', async () => {
  const { path } = await call('POST', 'projects/pick')
  if (path) await addPath(path)
})
async function addPath(path, init = false) {
  try {
    const p = await call('POST', 'projects', { path, init })
    s.adding = null
    drafts.delete('path')
    await refresh()
    s.open = { id: p.id }
    keep()
    say(`${p.name} is added.`)
  } catch (e) {
    if (init || !/not inside a git repo/.test(e.message)) throw e
    s.adding = { path, init: true }
  }
}

function addBox() {
  const a = s.adding
  if (a.init)
    return h('div', { class: 'addbox', key: 'init' }, h('div', { class: 'note' },
      h('div', null, h('b', null, 'This folder has no history yet.'), ' Agents need git to work on a copy of it. Start one? Your files stay as they are.'), h('div', { class: 'mono path' }, a.path),
      h('div', { class: 'acts' }, button('Start and add', () => act('add', () => addPath(a.path, true)), { cls: 'main', name: 'add' }), button('Cancel', () => ((s.adding = null), draw())))))
  const typed = () => act('add', () => addPath(root.querySelector('.addbox .input').value.trim()))
  return h('div', { class: 'addbox', key: 'add' }, h('div', { class: 'note' },
    button(s.busy.has('pick') ? 'Choose it in the box that opened' : 'Choose a folder', pickFolder, { cls: 'main', icon: 'folder', name: 'pick' }),
    h('div', { class: 'write' }, h('textarea', { class: 'input', rows: 1, 'aria-label': "Or the folder's path", placeholder: 'Or paste its path', spellcheck: 'false', value: drafts.get('path') ?? '', oninput: e => drafts.set('path', e.target.value), onkeydown: e => e.key === 'Enter' && (e.preventDefault(), typed()) }), button('Add', typed, { name: 'add' })),
    h('div', { class: 'acts' }, button('Cancel', () => ((s.adding = null), draw())))))
}

function projectList() {
  const { projects, agents } = s.data
  return [
    h('header', { class: 'head', key: 'head' }, h('h1', null, 'Projects'), (projects.length > 0 || s.adding) && button('Add', add, { icon: 'add', off: !!s.adding })),
    s.adding && addBox(),
    h('div', { class: 'scroll', key: 'projects' }, projects.length
      ? projects.map(p => {
          const n = agents.filter(a => a.project === p.name && ['waiting', 'working'].includes(a.state)).length
          return h('button', { type: 'button', class: 'row', key: p.id, 'data-slide': '', onclick: () => ((s.open = { id: p.id }), (s.sure = null), keep(), draw()), 'aria-current': s.open?.id === p.id && wide.matches && 'true' },
            swatch(p.name), h('span', { class: 'name cut' }, p.name), h('span', { class: 'when' }, n ? many(n, 'agent') : ''), h('span', { class: 'sub mono' }, h('span', { class: 'cut' }, short(p.path))))
        })
      : !s.adding && h('div', { class: 'empty', key: 'empty' }, h('div', null, h('h2', null, 'No projects yet'), h('p', null, 'A project is a folder agents may work in. Each agent gets its own copy, so yours stays as it is.')), button('Add a project', add, { cls: 'main big' }))),
  ]
}

const FIELDS = [
  ['setup', 'Setup', 'Runs once in each new copy, before the agent starts.', 'npm install'],
  ['dev', 'Run', 'Starts the app, so you can look at what an agent made.', 'npm run dev'],
  ['gate', 'Check', 'Has to pass before yap merges work by itself. Changing it asks you once more, on your screen.', 'npm test'],
]
function projectPane() {
  const p = s.data.projects.find(p => p.id === s.open?.id)
  if (!p) return h('div', { class: 'quiet' }, mark(), s.data.projects.length ? 'Pick a project' : 'Its commands go here')
  const mine = (s.edits[p.id] ??= {})
  const changed = FIELDS.filter(([k]) => mine[k] !== undefined && mine[k].trim() !== (p[k] ?? ''))
  const save = () => act('save', async () => {
    const patch = Object.fromEntries(changed.map(([k]) => [k, mine[k].trim()]))
    if ('gate' in patch) say('Say yes in the box on your screen.')
    await call('PATCH', `projects/${p.id}`, patch)
    delete s.edits[p.id]
    await refresh()
    say('Saved.')
  })
  return [
    h('header', { class: 'who', key: 'who' },
      h('div', { class: 'title' }, button('', () => ((s.open = null), keep(), draw()), { cls: 'square back', icon: 'back', label: 'Back to projects' }), h('div', null, h('h2', null, p.name), h('div', { class: 'facts mono' }, h('span', { class: 'path' }, p.path)))),
      h('div', { class: 'tools' }, button('Folder', () => act('folder', () => call('POST', `projects/${p.id}/folder`)), { icon: 'folder', name: 'folder' }), p.tracker && h('a', { class: 'btn', href: `https://github.com/${p.tracker}`, target: '_blank', rel: 'noreferrer' }, glyph('out'), 'GitHub'),
        button(s.busy.has('forget') ? 'Answer on your screen' : 'Remove', () => act('forget', async () => {
          await call('POST', 'projects/forget', { name: p.name })
          s.open = null
          keep()
          await refresh()
          say(`${p.name} is removed. Its folder is untouched.`)
        }), { cls: 'end', name: 'forget' }))),
    h('div', { class: 'scroll', key: `p${p.id}` }, h('div', { class: 'form' },
      FIELDS.map(([k, label, hint, example]) => h('div', { class: 'field', key: k }, h('label', { for: `f-${k}` }, label), h('textarea', { id: `f-${k}`, class: 'input', rows: 1, spellcheck: 'false', value: mine[k] ?? p[k] ?? '', placeholder: (k === 'gate' && p.hint) || example, oninput: e => ((mine[k] = e.target.value.replace(/\n/g, ' ')), draw()), onkeydown: e => e.key === 'Enter' && (e.preventDefault(), save()) }), h('div', { class: 'hint' }, hint))),
      h('div', { class: 'acts' }, button(s.busy.has('save') ? 'Saving' : 'Save', save, { cls: 'main', off: !changed.length, name: 'save' })))),
  ]
}

// ---- Browsers

const connect = () => act('offer', async () => {
  s.offer = await call('POST', 'browsers/offer')
  tick()
})
let ticking
function tick() {
  clearInterval(ticking)
  ticking = setInterval(() => (s.offer ? draw() : clearInterval(ticking)), 1000)
}

function offerBox() {
  const o = s.offer
  const left = Math.max(0, o.until - now())
  const close = button('', () => ((s.offer = null), draw()), { icon: 'close', cls: 'square', label: 'Close' })
  if (!left)
    return h('div', { class: 'offer', key: 'offer' }, h('div', null, h('b', null, 'That code has run out.')), h('div', { class: 'acts' }, button('Make a new one', connect, { cls: 'main', name: 'offer' }), close))
  const copy = async () => {
    await navigator.clipboard.writeText(o.code).then(() => ((o.copied = true), draw(), setTimeout(() => ((o.copied = false), draw()), 2000)), () => say('Select the code and copy it.', true))
  }
  return h('div', { class: 'offer', key: 'offer' },
    o.link && button('Open Rinai and connect', () => act('openlink', () => call('POST', 'browsers/open')), { cls: 'main big', icon: 'out', name: 'openlink' }),
    h('div', { class: 'or' }, o.link ? 'Or, in another browser, open Rinai, choose Connect and paste this code:' : 'Paste this code where you connect:'),
    h('div', { class: 'code' }, h('output', { tabindex: 0 }, o.code), button(o.copied ? 'Copied' : 'Copy', copy, { icon: o.copied ? 'tick' : 'copy' })),
    h('div', { class: `clock ${left < 60_000 ? 'late' : ''}` }, h('span', null, 'Works once, for'), bar(Math.min(1, left / 600_000)), h('span', { class: 'mono' }, `${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`)),
    h('div', { class: 'acts' }, button('Cancel', () => ((s.offer = null), draw()))))
}
function bar(part) {
  const i = h('i')
  i.style.transform = `scaleX(${part})`
  return h('div', { class: 'bar' }, i)
}

// The question is outside this window, and may be behind it.
const askedBox = () => h('div', { class: 'offer', key: 'asked', role: 'status' }, h('div', null, h('b', null, 'Answer on your screen.'), ' yap asks there before it lets a browser in. No answer in two minutes is a no.'))

function browserList() {
  const { browsers } = s.data
  const asks = s.busy.has('offer')
  return [
    h('header', { class: 'head', key: 'head' }, h('h1', null, 'Browsers'), (browsers.length > 0 || s.offer) && button('Connect', connect, { icon: 'add', off: !!s.offer, name: 'offer' })),
    lineDown(),
    h('div', { class: 'scroll', key: 'browsers' },
      asks ? askedBox() : s.offer && offerBox(),
      browsers.map(b => h('div', { class: `browser ${b.on ? 'on' : ''}`, key: b.id, 'data-slide': '' }, glyph('browsers'),
        h('div', { class: 'cut' }, h('div', { class: 'name cut', title: b.name }, b.name), h('div', { class: 'sub cut' }, b.on ? 'Connected now' : `Last seen ${ago(b.seen || b.at)}`)),
        twice(`b${b.id}`, 'Remove', 'Remove it?', () => act(`b${b.id}`, async () => {
          await call('DELETE', `browsers/${encodeURIComponent(b.id)}`)
          await refresh()
          say(`${b.name} can no longer reach this computer.`)
        })))),
      !browsers.length && !s.offer && !asks && h('div', { class: 'empty', key: 'empty' }, h('div', null, h('h2', null, 'No browser is connected'), h('p', null, 'Connect one to start agents on this computer from Rinai, and to follow them from anywhere.')), button('Connect a browser', connect, { cls: 'main big', name: 'offer' })),
      browsers.length > 0 && h('p', { class: 'aside', key: 'who' }, 'A connected browser can start agents in your projects and talk to them.')),
  ]
}

// ---- Settings

function settingsList() {
  const { settings, login, tray, version, name, startedAt, system, agents } = s.data
  const set = (k, v) => act(`set${k}`, () => call('PATCH', 'settings', { [k]: v }).then(refresh))
  const windows = system === 'win32'
  const opt = (label, hint, control, cls = '') => h('div', { class: `opt ${cls}` }, h('div', null, h('div', { class: 'label' }, label), hint && h('div', { class: 'hint' }, hint)), control)
  const toggle = (k, on, label, off) => h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': label, disabled: off, onclick: () => set(k, !on) })
  const icon = tray ? null : windows ? "Needs yap's icon by the clock." : 'On Windows for now.'
  const NOTIFY = [['all', 'Everything'], ['asks', 'Questions'], ['off', 'Off']]
  const working = agents.filter(a => a.state === 'working' && a.kind !== 'session').length
  return [
    h('header', { class: 'head', key: 'head' }, h('h1', null, 'Settings')),
    h('div', { class: 'scroll', key: 'settings' },
      opt('Start when I log in', windows ? 'So this computer is there when you open Rinai.' : 'On Windows for now.', toggle('login', login, 'Start when I log in', !windows)),
      opt('Notifications', icon ?? 'When an agent asks, finishes or fails.', h('div', { class: 'pick', role: 'radiogroup', 'aria-label': 'Notifications' }, NOTIFY.map(([v, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(settings.notify === v), disabled: !tray, onclick: () => set('notify', v) }, l))), 'wrap'),
      opt('Keep the computer awake', icon ?? 'While an agent works. The screen can still turn off.', toggle('awake', settings.awake, 'Keep the computer awake', !tray)),
      opt('Agents in the background', 'The most that run at once.', h('div', { class: 'step' },
        button('', () => set('spawns', settings.spawns - 1), { icon: 'less', cls: 'square', label: 'One less', off: settings.spawns <= 1, name: 'setspawns' }), h('output', null, String(settings.spawns)), button('', () => set('spawns', settings.spawns + 1), { icon: 'add', cls: 'square', label: 'One more', off: settings.spawns >= 50, name: 'setspawns' }))),
      opt(`yap ${version}`, `On ${name}, running since ${new Date(startedAt).toLocaleString([], now() - startedAt > 86_400_000 ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' })}.${working ? ` Quitting stops ${many(working, 'agent')}.` : ''}`,
        twice('quit', 'Quit yap', 'Quit it?', () => act('quit', async () => {
          await call('POST', 'app/quit')
          s.quit = true
        })))),
  ]
}

// ---- The whole window

const PLACES = [['now', 'Now', nowList, agentPane], ['projects', 'Projects', projectList, projectPane], ['browsers', 'Browsers', browserList], ['settings', 'Settings', settingsList]]

function view() {
  if (s.line === 'out')
    return h('div', { class: 'whole', key: 'out' }, mark(), h('h1', null, 'Open yap again'), h('p', null, 'This window is no longer signed in. Close it, then click the icon by the clock, or type ', h('kbd', null, 'yap app'), ' in a terminal.'))
  if (s.line === 'off')
    return h('div', { class: 'whole off', key: 'off', role: 'status' }, mark(), h('h1', null, s.quit ? 'yap has quit' : 'yap has stopped'), h('p', null, s.quit ? 'You can close this window. To start it again, type ' : s.data?.tray ? 'The icon by the clock brings it back, and this window carries on. If it stays away, type ' : 'This window carries on when yap is back. To start it, type ', h('kbd', null, s.data && s.data.system !== 'win32' ? 'yap start' : 'yap tray'), ' in a terminal.'))
  const loading = !s.data
  const waiting = s.data?.agents.filter(a => a.state === 'waiting').length
  const [, , list, pane] = PLACES.find(p => p[0] === s.at)
  return h('div', { class: `frame ${s.open && !wide.matches ? 'reading' : ''}`, key: 'frame' },
    h('main', { class: 'main' },
      h('div', { class: `split ${pane ? '' : 'one'}` },
        h('div', { class: 'pane list', key: s.at }, loading ? ghosts() : list()),
        pane && h('div', { class: 'pane detail', key: `d${s.at}` }, !loading && pane())),
      s.toast && h('div', { class: `toast ${s.toast.bad ? 'bad' : ''}`, role: 'status', key: `t${s.toast.text}` }, h('span', null, s.toast.text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => ((s.toast = null), draw()) }, glyph('close')))),
    h('nav', { class: 'places', 'aria-label': 'Places' },
      h('div', { class: 'home' }, mark(), 'yap'),
      PLACES.map(([id, label]) => h('button', { type: 'button', class: 'place', 'aria-current': s.at === id && 'page', onclick: () => go(id) }, glyph(id), label, id === 'now' && waiting > 0 && h('span', { class: 'count' }, String(waiting), h('span', { class: 'sr' }, ' waiting for you')))),
      h('div', { class: 'foot' }, s.data && [h('b', { class: 'cut' }, s.data.name), h('span', { class: 'cut' }, !s.data.browsers.length ? 'No browser yet' : s.data.line.connected ? `${many(s.data.browsers.filter(b => b.on).length, 'browser')} connected` : "Can't reach Rinai")])))
}

const ghosts = () => [
  s.at === 'now' ? h('div', { class: 'tally' }, Object.entries(STATES).map(([k, l]) => h('div', { class: `cell ${k} none` }, h('span', { class: 'n' }, shape(k), '–'), l))) : h('header', { class: 'head' }, h('h1', null, PLACES.find(p => p[0] === s.at)[1])),
  h('div', { class: 'scroll', 'aria-busy': 'true', 'aria-label': 'Loading' }, h('div', { class: 'group' }), [58, 74, 46, 66].map(w => {
    const g = h('div', { class: 'ghost' }, h('i'), h('i'), h('i'))
    g.style.setProperty('--w', `${w}%`)
    return g
  })),
]

let last = ''
function draw() {
  const pane = root.querySelector('.log')
  const down = pane && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40
  const place = `${s.at} ${s.only} ${s.line}`
  const paint = () => patch(root, [view()])
  if (place === last) sliding(root, paint)
  else paint()
  last = place
  const next = root.querySelector('.log')
  if (next && (next !== pane || down)) next.scrollTop = next.scrollHeight
  const n = s.data?.agents.filter(a => a.state === 'waiting').length
  document.title = n && s.line === 'on' ? `(${n}) yap` : 'yap'
}

// ---- Start

{
  const asked = new URLSearchParams(location.hash.slice(1))
  s.wanted = asked.get('open')
  if (asked.get('ticket')) {
    // Out of the address before anything else: it is nobody's to copy.
    history.replaceState(null, '', location.pathname + location.search)
    await enter(asked.get('ticket'))
  }
  const [at, a, b] = decodeURIComponent(location.hash.slice(1)).split('/')
  if (PLACES.some(p => p[0] === at)) {
    s.at = at
    if (at === 'now' && a && b) s.open = { kind: a, id: b }
    if (at === 'projects' && a) s.open = { id: Number(a) }
  }
}
draw()
refresh().then(() => {
  const w = s.wanted && s.data?.agents.find(a => a.id === s.wanted || a.id.startsWith(s.wanted))
  if (w) open(w)
  else keep()
})
listen()
setInterval(draw, 30_000)
wide.addEventListener('change', () => (refresh(), draw()))
function follow(e) {
  const a = e.target.closest?.('a[href^=http]')
  if (!a) return
  e.preventDefault()
  act('browse', () => call('POST', 'app/browse', { url: a.href }))
}
addEventListener('click', follow)
// The middle button too: on its own it opens the link in this window's profile.
addEventListener('auxclick', e => e.button === 1 && follow(e))
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return
  if (s.toast) s.toast = null
  else if (s.adding) s.adding = null
  else if (s.offer && s.at === 'browsers') s.offer = null
  else if (s.open && !wide.matches && !/TEXTAREA|INPUT/.test(e.target.nodeName)) return go(s.at)
  draw()
})
// One window: a new one, from the icon or a notification, takes over from the one before it.
if (!demo && matchMedia('(display-mode: standalone), (display-mode: minimal-ui)').matches) {
  const others = new BroadcastChannel('yap')
  others.onmessage = () => close()
  others.postMessage('here')
}
