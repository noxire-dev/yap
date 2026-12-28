import { h, memo, patch, sliding } from './dom.js'
import { glyph, mark } from './glyphs.js'
import { bare, prose } from './words.js'

const query = new URLSearchParams(location.search)
const demo = query.has('demo') ? await import('./demo.js').then(m => m.play(query.get('demo'))) : null
const root = document.getElementById('app')

// ---- What the page knows

/** `at`: 'home' (the list, all there is of it on a small window) | 'agent' | 'new' | 'settings'. `data`: /api/app's answer, the last one there was. `line`: 'loading' | 'on' | 'off' (yap has stopped) | 'out' (not signed in). */
const s = { data: null, line: 'loading', at: 'home', open: null, one: null, gone: false, earlier: false, project: null, offer: null, adding: null, toast: null, sure: null, start: null, agents: null, box: false, unsent: null, busy: new Set(), edits: {}, steps: new Set() }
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
  if (!res.ok) throw Object.assign(new Error(out.error ?? 'That did not work.'), { status: res.status, code: out.code })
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
    // A no in the box on the screen is an answer, not trouble.
    if (e.code === 'declined') say('Not changed.')
    else if (!e.said) say(e.message, true)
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

/** Trouble is about where it happened: it doesn't follow the person elsewhere. */
const settled = () => s.toast?.bad && !away && (s.toast = null)

// ---- Keeping up with yap

let reading = false, again = false
async function refresh() {
  if (reading) return void (again = true)
  reading = true
  try {
    const was = s.data?.browsers.length, began = s.data?.startedAt
    s.data = await call('GET', 'app')
    back()
    // A code lives in yap's memory only.
    if (s.offer && began && s.data.startedAt !== began) s.offer = { dead: true }
    if (s.offer && was !== undefined && s.data.browsers.length > was) {
      const b = [...s.data.browsers].sort((x, y) => y.at - x.at)[0]
      s.offer = null
      say(`${b.name} is connected.`)
    }
    if (s.at === 'home') home()
    if (s.at === 'new') form()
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
  if (s.at !== 'agent' || !o) return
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
const keep = () => history.replaceState(null, '', `${location.pathname}${location.search}#${s.at}${s.at === 'agent' ? `/${s.open.kind}/${s.open.id}` : ''}`)

function go(at) {
  settled()
  Object.assign(s, { at, open: null, one: null, gone: false, sure: null, adding: null })
  keep()
}

/** With room beside the list there is always something to read: who waits longest, or a new one to start. */
function home() {
  if (!wide.matches) return
  if (s.data?.agents[0]) open(s.data.agents[0], false)
  else if (s.data) go('new'), form()
}

function open(a, now = true) {
  if (now) settled()
  if (s.open?.id !== a.id) s.one = null
  Object.assign(s, { at: 'agent', open: { kind: a.kind, id: a.id }, gone: false, sure: null, adding: null })
  keep()
  if (now) draw(), readOne().then(() => (draw(), bottom()))
}

function settings() {
  if (s.at !== 'settings') go('settings')
  draw()
  root.querySelector('.page')?.scrollTo(0, 0)
}

/** Back to the list, at the row that was left. */
function leave() {
  const o = s.open
  held = o ? `${o.kind} ${o.id}` : s.at
  go('home')
  home()
  draw()
  readOne().then(() => (draw(), bottom()))
}

const bottom = () => {
  const log = root.querySelector('.log')
  if (log) log.scrollTop = log.scrollHeight
}

// ---- The keyboard's place

// What can be come back to carries data-spot, and `held` is the last one that had the focus. When a drawing takes away
// what had it, the next best place gets it, so Tab never starts over from the top.
let held = ''
addEventListener('focusin', e => {
  const at = e.target.closest?.('[data-spot]')
  if (at) held = at.dataset.spot
})
const seen = el => (el?.checkVisibility() && !el.closest('[inert]') ? el : null)
const spots = how => [...root.querySelectorAll(how)].find(seen)
const spot = name => name && spots(`[data-spot="${CSS.escape(name)}"]`)
function settle(had) {
  if (!had || had === document.body || (had.isConnected && !had.disabled && seen(had))) return
  const next = (s.line === 'on' && spot(held)) || spots('.whole h1') || spots('.compose textarea') || (s.open && spot(`${s.open.kind} ${s.open.id}`)) || spots('h1') || spots('[data-spot]')
  next?.focus()
}

/** Puts words in a field, on the screen too. */
function fill(key, text) {
  drafts.set(key, text)
  const field = root.querySelector(`textarea[data-draft="${CSS.escape(key)}"]`)
  if (field) field.value = text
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
const tile = name => h('i', { class: 'tile', hue: hue(name), 'aria-hidden': 'true' }, [...name][0]?.toUpperCase())
/** A path as a person says it: from their own folder. */
const short = path => path.replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+(?=[\\/])/, '~')

const button = (label, on, o = {}) =>
  h('button', { type: 'button', class: `btn ${o.cls ?? ''}`, onclick: on, disabled: o.off, 'aria-disabled': s.busy.has(o.name) && 'true', title: o.title, 'aria-label': o.label, 'data-spot': o.spot, key: o.key }, o.icon && glyph(o.icon), label && h('span', null, label))

/** Asks once more in its own place before it does what can't be undone. The button keeps its size. */
function twice(name, label, sure, on, o = {}) {
  const armed = s.sure === name
  return h('button', {
    type: 'button', class: `btn two ${armed ? 'sure' : ''} ${o.cls ?? ''}`, disabled: o.off, 'aria-disabled': s.busy.has(name) && 'true',
    onclick: () => (armed ? on() : ((s.sure = name), draw(), setTimeout(() => s.sure === name && ((s.sure = null), draw()), 5000))),
    onblur: () => armed && ((s.sure = null), draw()),
  }, o.icon && !armed && glyph(o.icon), h('span', null, armed ? sure : label))
}

/** One of a few: a single stop for Tab, and the arrows move the choice. */
const choice = (label, list, value, on, off) =>
  h('div', { class: 'pick', role: 'radiogroup', 'aria-label': label }, list.map(([v, text], i) =>
    h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(v === value), disabled: off,
      tabindex: v === value || (!i && !list.some(l => l[0] === value)) ? 0 : -1,
      onclick: () => on(v),
      onkeydown: e => {
        const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
        if (!by) return
        e.preventDefault()
        const next = (i + by + list.length) % list.length
        e.currentTarget.parentElement.children[next].focus()
        on(list[next][0])
      },
    }, text)))

/** One of many. It is made again only when what it lists changes, so it holds still while it is open. */
const select = (key, label, list, value, on, off) =>
  memo(key, JSON.stringify([list, off]), () => h('select', { 'aria-label': label, disabled: off, onchange: e => on(e.target.value) }, list.map(([v, text]) => h('option', { value: v, selected: v === value }, text))))

/**
 * The one box words go in: `top` over the field, `left` under it, and its button. Enter sends, Shift+Enter is a new
 * line. `off`: nothing hears it, and the words stay.
 */
function box(key, hint, label, send, { off = false, cls = '', top, left, icon, rows = 1, busy = s.busy.has(key) } = {}) {
  const go = async e => {
    const field = e.currentTarget.closest('.compose').querySelector('textarea')
    const text = field.value.trim()
    if (off || busy) return
    if (!text) return field.focus()
    if (await act(key, () => send(text))) {
      field.value = ''
      drafts.delete(key)
      if (seen(field)) field.focus()
      draw()
    }
  }
  return h('div', { class: `compose ${cls}`, key: `w${key}`, onmousedown: e => /compose|bar/.test(e.target.className) && (e.preventDefault(), root.querySelector('.compose textarea').focus()) }, top,
    h('textarea', {
      rows, readonly: busy, value: drafts.get(key) ?? '', placeholder: hint, 'aria-label': hint, 'data-draft': key, 'data-spot': `say ${key}`,
      oninput: e => drafts.set(key, e.target.value),
      onkeydown: e => e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.preventDefault(), go(e)),
    }),
    h('div', { class: 'bar', key: 'bar' }, h('div', { class: 'left' }, left),
      h('button', { type: 'button', class: `send ${icon ? 'round' : ''}`, disabled: off, 'aria-disabled': busy && 'true', 'aria-label': icon && label, title: icon && label, onclick: go }, icon ? glyph(icon) : label)))
}

const STATES = { waiting: 'Waiting for you', failed: 'Failed', working: 'Working', idle: 'Idle', done: 'Done', stopped: 'Stopped' }
const strip = (bold, rest) => h('div', { class: 'strip', role: 'status', key: 'strip' }, h('b', null, bold), ' ', rest)

// ---- The list

const spin = () => h('i', { class: 'spin' })
/** The end of a row, always as wide: what it needs of you, that it is at work, or when it was. */
const tail = a =>
  a.state === 'waiting' ? h('span', { class: 'tail ask' }, 'Answer')
  : a.state === 'failed' ? h('span', { class: 'tail bad' }, 'Failed')
  : a.state === 'working' ? h('span', { class: 'tail' }, spin(), h('span', { class: 'sr' }, 'Working'))
  : h('span', { class: 'tail' }, age(a.at))

const row = a =>
  h('button', { type: 'button', class: 'row', key: a.kind + a.id, 'data-slide': '', 'data-spot': `${a.kind} ${a.id}`, onclick: () => open(a), 'aria-current': s.at === 'agent' && s.open.id === a.id && 'true', title: a.name.length > 28 ? bare(a.name) : null },
    tile(a.project), h('span', { class: 'name cut' }, bare(a.name)), tail(a),
    h('span', { class: 'sub cut' }, a.project, a.kind === 'session' && ', in a terminal'))

const FEW = 6
function list() {
  const { agents, line } = s.data
  const of = (...states) => agents.filter(a => states.includes(a.state))
  const past = of('idle', 'done', 'stopped').sort((a, b) => b.at - a.at)
  const shown = s.earlier || past.length <= FEW + 1 ? past : past.slice(0, FEW)
  const group = (title, rows, more) => rows.length > 0 && [h('h2', { class: 'group', key: title }, title), rows.map(row), more]
  return [
    h('header', { class: 'top', key: 'top' }, h('div', { class: 'home' }, mark(), 'yap')),
    h('div', { class: 'fresh', key: 'fresh' }, h('button', { type: 'button', class: 'btn', 'aria-current': s.at === 'new' && 'page', 'data-spot': 'new', onclick: () => start() }, glyph('add'), 'New agent')),
    h('div', { class: 'scroll', key: 'agents' },
      group('Needs you', of('waiting', 'failed')),
      group('Working', of('working')),
      group('Earlier', shown, past.length > shown.length && h('button', { type: 'button', class: 'more', key: 'more', onclick: () => ((s.earlier = true), draw()) }, `Show ${past.length - shown.length} more`)),
      !agents.length && h('p', { class: 'none', key: 'none' }, 'Agents show up here, also the ones you open in a terminal.')),
    h('footer', { class: 'foot', key: 'foot' },
      line.relay && !line.connected && h('div', { class: 'down', role: 'status' }, "Can't reach Rinai"),
      h('button', { type: 'button', class: 'place', 'aria-current': s.at === 'settings' && 'page', 'data-spot': 'settings', onclick: settings }, glyph('settings'), 'Settings')),
  ]
}

/** A page's own way back: to the list on a small window. */
const goBack = () => button('', leave, { cls: 'square back', icon: 'back', label: 'Back to the list' })

// ---- Starting one

const chosen = () => {
  try {
    return JSON.parse(localStorage.getItem('yap-start')) ?? {}
  } catch {
    return {}
  }
}
const remember = ({ project, agent, models, plan }) => localStorage.setItem('yap-start', JSON.stringify({ project, agent, models, plan }))

/** What is installed here, asked again at each opening: `s.agents` is the last answer, or the Error there was. */
let looking
const look = () => (looking = call('GET', 'agents/options').then(o => (s.agents = o.agents), e => (s.agents = Array.isArray(s.agents) ? s.agents : e)).then(draw))
const agentOf = st => Array.isArray(s.agents) && (s.agents.find(a => a.id === st.agent) ?? s.agents[0])
const modelOf = (st, a) => a.models.find(m => m.id === st.models[a.id]) ?? a.models[0]

/** What the next one is started with. Its project may have been removed since. */
function form(project) {
  const names = s.data.projects.map(p => p.name)
  if (!s.start) {
    const was = chosen()
    s.start = { project: was.project, agent: was.agent, models: was.models ?? {}, plan: was.plan === true, error: '' }
    look()
  }
  if (project) s.start.project = project
  if (!names.includes(s.start.project)) s.start.project = names[0]
}
function start(project) {
  go('new')
  form(project)
  look()
  draw()
  const field = root.querySelector('.pane textarea')
  field?.focus()
  field?.setSelectionRange(field.value.length, field.value.length)
}

async function begin(text) {
  const st = s.start
  st.error = ''
  draw()
  try {
    await looking
    const a = agentOf(st)
    if (!a) throw new Error('There is no agent on this computer to start.')
    const model = modelOf(st, a)
    const got = await call('POST', 'agents', { project: st.project, text, agent: a.id, ...(model && model.id !== 'default' ? { model: model.id } : {}), plan: st.plan })
    remember(st)
    // Somewhere else by now: it started, and that is where they stay.
    if (s.at === 'new') open(got)
    refresh()
  } catch (e) {
    if (s.at === 'new') st.error = e.message
    else say(`It did not start. ${e.message}`, true)
    throw Object.assign(e, { said: true })
  }
}

function newPane() {
  const st = s.start
  if (!s.data.projects.length)
    return h('div', { class: 'begin', key: 'first' }, goBack(), h('div', { class: 'mid' }, mark(), h('h1', { tabindex: -1 }, 'Choose a project to start in'), h('p', null, 'It is a folder with your code. Each agent works in its own copy, so yours stays as it is.'), addBox()))
  const a = agentOf(st)
  const set = more => {
    Object.assign(st, more)
    remember(st)
    draw()
  }
  const trouble = s.agents instanceof Error ? [`yap couldn't see which agents are on this computer. ${s.agents.message}`, 'Try again']
    : s.agents && !a ? ['It takes Claude Code or Codex, and neither is on this computer yet. Install one, sign in to it, then look again.', 'Look again'] : null
  // One list for who does it and with what: the agent's own default goes by the agent's name.
  const kinds = a ? s.agents.flatMap(x => x.models.map(m => [`${x.id} ${m.id}`, m.id === 'default' ? x.name : `${x.name} · ${m.name}`])) : [['', trouble ? 'No agent' : 'Looking']]
  const pickKind = v => {
    const [agent, ...model] = v.split(' ')
    set({ agent, models: { ...st.models, [agent]: model.join(' ') } })
  }
  return h('div', { class: 'begin', key: 'begin' }, goBack(), h('div', { class: 'mid' },
    mark(), h('h1', { tabindex: -1 }, 'What should the agent do?'),
    box('start', 'Describe the change, and how you will know it is done', s.busy.has('start') ? 'Starting' : 'Start', begin, {
      cls: 'tall', rows: 3, off: !!trouble,
      left: [
        select('project', 'Project', s.data.projects.map(p => [p.name, p.name]), st.project, v => set({ project: v })),
        select(`kind ${a?.id}`, 'Agent', kinds, a ? `${a.id} ${modelOf(st, a)?.id}` : '', pickKind, !a),
        h('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.plan), onclick: () => set({ plan: !st.plan }) }, h('i', { class: 'check' }, st.plan && glyph('tick')), 'Plan first'),
      ],
    }),
    trouble ? h('div', { class: 'oops', key: 'none', role: 'status' }, h('div', null, trouble[0]), button(trouble[1], () => ((s.agents = null), draw(), look())))
      : st.error ? h('div', { class: 'oops', key: 'oops', role: 'alert' }, h('div', null, st.error))
      : h('p', { class: 'hint', key: 'hint' }, st.plan ? 'It answers with a plan and changes nothing until you reply.' : 'It works in its own copy, not in your files.')),
    !s.data.browsers.length && h('p', { class: 'aside', key: 'link' }, 'Start agents from your phone or another computer too: ', h('button', { type: 'button', onclick: () => (settings(), connect()) }, 'connect a browser')))
}

// ---- One agent

/** What it said. A run of steps is one line, the last of them, and opens. */
function log(a) {
  const out = []
  let steps = []
  const flush = live => {
    if (!steps.length) return
    const mine = steps, id = `${a.id}:${mine[0].n}`, all = s.steps.has(id), end = mine.at(-1)
    out.push(memo(`s${mine[0].n}`, `${end.n}.${all}.${live}`, () =>
      h('div', { class: 'steps' },
        h('button', { type: 'button', 'aria-expanded': String(all), onclick: () => ((all ? s.steps.delete(id) : s.steps.add(id)), draw()) }, live ? spin() : glyph('go'), h('span', null, many(mine.length, 'step')), !all && h('span', { class: 'mono cut' }, end.text)),
        all && h('div', { class: 'each' }, mine.map(e => h('div', { class: 'mono', title: e.text }, e.text))))))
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
      e.kind === 'you' ? h('div', { class: `you ${e.text.length > 700 ? 'long' : ''}` }, h('div', null, e.text))
      : e.kind === 'text' ? h('div', { class: 'prose' }, prose(e.text))
      : e.text === 'stopped' || (a.state === 'stopped' && /^stopped\b/i.test(e.text)) ? h('div', { class: 'dim' }, 'You stopped it here.')
      : e.kind === 'setup' ? h('div', { class: 'mono dim' }, e.text)
      : h('div', { class: 'oops' }, h('div', null, e.text || 'It ended with an error.'))))
  }
  const working = a.state === 'working' && !s.gone
  flush(working)
  if (working && a.events.at(-1)?.kind !== 'tool') out.push(h('div', { class: 'soon', key: 'soon' }, spin(), 'Working'))
  return out
}

function agentPane() {
  const o = s.open
  const listed = s.data.agents.find(x => x.id === o.id && x.kind === o.kind)
  const a = s.one?.id === o.id ? { ...s.one, ...listed } : null
  if (!a)
    return h('header', { class: 'who', key: 'who' }, goBack(), h('div', { class: 'title' }, h('h1', { class: 'cut', tabindex: -1 }, s.gone ? 'This agent is gone' : bare(listed?.name ?? '')),
      h('div', { class: 'facts' }, s.gone ? 'It ended more than a day ago, or its terminal was closed.' : (listed?.project ?? ''))))
  if (s.gone) a.can = { say: false, stop: false, folder: false }
  const path = `agents/${a.kind}/${encodeURIComponent(a.id)}`
  const field = `say${a.id}`
  /** A message that never went out goes back in the field, before what is typed there now. */
  const restore = got => {
    if (got?.queued) fill(field, [got.queued, drafts.get(field)?.trim()].filter(Boolean).join('\n\n'))
    // Said under the field, for as long as the words are there.
    if (got?.queued) s.unsent = { field, text: `This was not sent.${got.images?.length ? ` Its ${got.images.length === 1 ? 'picture is' : 'pictures are'} gone: add ${got.images.length === 1 ? 'it' : 'them'} again in Rinai.` : ''}` }
  }
  const stop = () => act('stop', async () => {
    restore(await call('POST', `${path}/stop`))
    await refresh()
  })
  const takeBack = () => act('unqueue', async () => {
    restore(await call('POST', `${path}/unqueue`))
    await refresh()
    root.querySelector('.compose textarea')?.focus()
  })
  const send = text => call('POST', `${path}/say`, { text }).then(async () => {
    s.unsent = null
    await refresh()
    if (a.kind !== 'chat') say(a.state === 'working' ? 'Sent. It reads it at its next step.' : 'Sent.')
    bottom()
  })
  const [q] = a.asks
  const answer = text => call('POST', `${path}/say`, { text, re: q.id }).then(refresh)
  const hint = s.unsent?.field === field && drafts.get(field) ? s.unsent.text
    : a.kind !== 'chat' ? 'It reads this at its next step.'
    : a.queued ? (a.can.stop ? 'Another message replaces the one that waits.' : '')
    : a.can.stop ? 'It reads this when this turn ends.' : ''
  const left = s.gone && [field, ...a.asks.map(q => q.id)].find(k => drafts.get(k)?.trim())
  const app = !s.gone && a.run?.url && /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(a.run.url) && a.run.url
  return [
    h('header', { class: 'who', key: 'who' }, goBack(),
      h('div', { class: 'title' }, h('h1', { class: 'cut', title: bare(a.name), tabindex: -1 }, bare(a.name)),
        h('div', { class: 'facts cut' }, h('span', { class: s.gone ? '' : a.state }, s.gone ? 'Gone' : STATES[a.state]), ` in ${a.project}`, a.task && `, for task #${a.task}`)),
      h('div', { class: 'tools' },
        app && h('a', { class: 'btn', href: app, target: '_blank', rel: 'noreferrer' }, 'Open app'),
        a.pr && h('a', { class: 'btn', href: a.pr.url, target: '_blank', rel: 'noreferrer', title: 'Open the pull request' }, glyph('pull'), `#${a.pr.number}`),
        a.can.stop && (a.kind === 'spawn' ? twice('stop', 'Stop', 'Stop it?', stop, { icon: 'stop' }) : button('Stop', stop, { icon: 'stop', name: 'stop' })),
        a.can.folder && button('', () => act('folder', () => call('POST', `${path}/folder`)), { cls: 'square', icon: 'folder', name: 'folder', label: 'Open its folder', title: a.branch ? `Open its folder (${a.branch})` : 'Open its folder' }))),
    h('div', { class: 'log', key: `log${a.id}`, tabindex: 0, 'aria-label': 'What it said' },
      a.kind === 'session'
        ? [h('p', { class: 'dim', key: 'why' }, a.files.length ? 'You talk to it in its own terminal. It changed these files:' : 'You talk to it in its own terminal. It has changed no files yet.'), a.files.length > 0 && h('div', { class: 'files', key: 'files' }, a.files.map(f => h('div', { class: 'mono' }, f)))]
        : log(a)),
    // What it asks takes the place of the plain reply: one field, and no doubt where an answer goes.
    h('footer', { class: 'reply', key: `reply${a.id}` },
      s.gone ? [h('p', { class: 'dim', key: 'gone', role: 'status' }, `${a.kind === 'session' ? 'Its terminal was closed.' : 'It has ended.'}${left ? ' What you typed is still here to copy.' : ''}`), left && box(left, 'Reply', 'Send', null, { off: true, icon: 'send' })]
      : q ? box(q.id, 'Your answer', 'Answer', answer, { cls: 'asks', top: h('div', { class: 'asked', key: 'asked' }, a.asks.length > 1 && h('div', { class: 'dim' }, `The first of ${a.asks.length} questions`), memo(`t${q.id}`, '', () => h('div', { class: 'prose' }, prose(q.text)))) })
      : a.can.say && box(field, a.kind === 'session' ? 'Leave it a message' : 'Reply', 'Send', send, { icon: 'send', left: h('span', { class: 'hint cut' }, hint),
          top: a.queued && h('div', { class: 'next', key: 'next' }, h('b', null, a.can.stop ? 'Next' : 'Not sent'), h('span', { class: 'cut', title: a.queued }, a.queued), button('Take back', takeBack, { name: 'unqueue' })) })),
  ]
}

// ---- Settings: projects

const add = () => ((s.adding = { path: '', init: false, error: '' }), draw(), root.querySelector('.addbox textarea')?.focus())
const pickFolder = () => act('pick', async () => {
  const { path } = await call('POST', 'projects/pick')
  if (path) await addPath(path)
})
const FOLDER = {
  no_path: () => `Paste the folder's whole path, like ${s.data.system === 'win32' ? 'C:/code/shop' : '/home/you/shop'}.`,
  no_folder: () => 'There is no folder at that path.',
  not_folder: () => 'That is a file. Paste the path of the folder it is in.',
}
async function addPath(path, init = false) {
  try {
    if (!path) throw Object.assign(new Error(), { code: 'no_path' })
    const p = await call('POST', 'projects', { path, init })
    s.adding = null
    drafts.delete('path')
    await refresh()
    if (s.at === 'new') return start(p.name)
    s.project = p.id
    held = `project ${p.id}`
    say(`${p.name} is added.`)
  } catch (e) {
    if (e.code === 'no_history' && !init) {
      s.adding = { path, init: true, error: '' }
      draw()
      root.querySelector('.addbox .main')?.focus()
    } else if (FOLDER[e.code]) {
      s.adding = { path, init: false, error: FOLDER[e.code]() }
      drafts.set('path', path)
      draw()
      root.querySelector('.addbox textarea')?.focus()
    } else throw e
  }
}

/** Also what a first run opens with, where there is nothing to cancel to. */
function addBox() {
  const a = s.adding ?? {}
  const cancel = (s.at !== 'new' || a.init) && button('Cancel', () => ((s.adding = null), draw()))
  if (a.init)
    return h('div', { class: 'addbox', key: 'init' },
      h('p', null, h('b', null, 'This folder has no git history yet.'), ' Agents work on a copy git makes from it. Start one with what is in the folder now? Your files stay as they are.'), h('div', { class: 'mono dim' }, a.path),
      h('div', { class: 'acts' }, button('Start and add', () => act('add', () => addPath(a.path, true)), { cls: 'main', name: 'add' }), cancel))
  const typed = () => act('add', () => addPath(root.querySelector('.addbox textarea').value.trim()))
  return h('div', { class: 'addbox', key: 'add' },
    h('div', { class: 'acts' }, button(s.busy.has('pick') ? 'Choose it in the box that opened' : 'Choose a folder', pickFolder, { cls: 'main', icon: 'folder', name: 'pick' }), cancel),
    h('div', { class: 'write' }, h('textarea', { class: 'input mono', rows: 1, 'aria-label': "Or the folder's path", placeholder: 'Or paste its path', spellcheck: 'false', 'aria-invalid': a.error && 'true', 'aria-describedby': a.error && 'path-error', value: drafts.get('path') ?? '', oninput: e => drafts.set('path', e.target.value), onkeydown: e => e.key === 'Enter' && (e.preventDefault(), typed()) }), button('Add', typed, { name: 'add' })),
    a.error && h('div', { class: 'wrong', id: 'path-error', role: 'alert', key: 'wrong' }, a.error))
}

const FIELDS = [
  ['setup', 'Setup', 'Runs once in each new copy, before the agent starts.', 'npm install'],
  ['dev', 'Run', 'Starts the app, so you can look at what an agent made.', 'npm run dev'],
  ['gate', 'Check', 'Has to pass before yap merges work by itself. Changing it asks you once more, on your screen.', 'npm test'],
]
const projectRow = p => {
  const on = s.project === p.id
  return h('div', { class: `proj ${on ? 'on' : ''}`, key: `p${p.id}` },
    h('button', { type: 'button', class: 'item', 'data-spot': `project ${p.id}`, 'aria-expanded': String(on), onclick: () => ((s.project = on ? null : p.id), draw()) },
      tile(p.name), h('div', { class: 'cut' }, h('div', { class: 'label cut' }, p.name), h('div', { class: 'hint cut', title: p.path }, short(p.path))), glyph('go')),
    on && projectForm(p))
}
function projectForm(p) {
  const mine = (s.edits[p.id] ??= {})
  const changed = FIELDS.filter(([k]) => mine[k] !== undefined && mine[k].trim() !== (p[k] ?? ''))
  const save = () => act('save', async () => {
    const patch = Object.fromEntries(changed.map(([k]) => [k, mine[k].trim()]))
    s.box = 'gate' in patch
    draw()
    await call('PATCH', `projects/${p.id}`, patch).finally(() => (s.box = false))
    delete s.edits[p.id]
    await refresh()
    say('Saved.')
  })
  // One in a terminal is the person's own, and goes on.
  const working = s.data.agents.filter(a => a.project === p.name && a.kind !== 'session' && ['waiting', 'working'].includes(a.state)).length
  const removing = s.busy.has('forget')
  return h('div', { class: 'form' },
    FIELDS.map(([k, label, hint, example]) => h('div', { class: 'field', key: k }, h('label', { for: `f-${k}` }, label), h('textarea', { id: `f-${k}`, 'data-spot': `field ${p.id} ${k}`, class: 'input mono', rows: 1, spellcheck: 'false', value: mine[k] ?? p[k] ?? '', placeholder: (k === 'gate' && p.hint) || example, oninput: e => ((mine[k] = e.target.value.replace(/\n/g, ' ')), draw()), onkeydown: e => e.key === 'Enter' && (e.preventDefault(), save()) }), h('div', { class: 'hint' }, hint))),
    (removing || s.box) && strip('Answer on your screen.', `${removing && working ? `${many(working, 'agent')} working here will be stopped. ` : ''}No answer in two minutes is a no.`),
    h('div', { class: 'acts' }, button(s.busy.has('save') && !s.box ? 'Saving' : 'Save', save, { cls: 'main', off: !changed.length, name: 'save' }),
      button('Folder', () => act('folder', () => call('POST', `projects/${p.id}/folder`)), { name: 'folder' }), p.tracker && h('a', { class: 'btn', href: `https://github.com/${p.tracker}`, target: '_blank', rel: 'noreferrer' }, 'GitHub'),
      button('Remove', () => act('forget', async () => {
        const { stopped = 0 } = await call('POST', 'projects/forget', { name: p.name })
        s.project = null
        await refresh()
        say(`${p.name} is removed${stopped ? `, and ${many(stopped, 'agent')} ${stopped === 1 ? 'was' : 'were'} stopped` : ''}. Its folder stays as it is, with the branches agents made there.`)
      }), { cls: 'end risk', name: 'forget' })))
}

// ---- Settings: browsers

const connect = () => s.offer || act('offer', async () => {
  s.offer = await call('POST', 'browsers/offer')
  tick()
})
/** Closes the code, and ends it: whoever has it can no longer use it. */
const drop = () => {
  if (s.offer.dead || s.offer.until <= now()) return (s.offer = null), draw()
  return act('unoffer', async () => {
    await call('DELETE', 'browsers/offer')
    s.offer = null
    say('That code no longer works.')
  })
}
let ticking
function tick() {
  clearInterval(ticking)
  ticking = setInterval(() => (s.offer ? draw() : clearInterval(ticking)), 1000)
}

function offerBox() {
  const o = s.offer
  const left = o.dead ? 0 : Math.max(0, o.until - now())
  if (!left)
    return h('div', { class: 'offer', key: 'offer' }, h('p', null, h('b', null, o.dead ? 'That code ended when yap started again.' : 'That code has run out.')), h('div', { class: 'acts' }, button('Make a new one', () => ((s.offer = null), connect()), { cls: 'main', name: 'offer' }), button('Close', drop)))
  const copy = async () => {
    await navigator.clipboard.writeText(o.code).then(() => ((o.copied = true), draw(), setTimeout(() => ((o.copied = false), draw()), 2000)), () => say('Select the code and copy it.', true))
  }
  return h('div', { class: 'offer', key: 'offer' },
    o.link && button('Open Rinai and connect', () => act('openlink', () => call('POST', 'browsers/open')), { cls: 'main', name: 'openlink' }),
    h('p', null, o.link ? 'In another browser: open Rinai, choose Connect and paste this code.' : 'Paste this code where you connect.'),
    h('div', { class: 'write' }, h('output', { class: 'mono', tabindex: 0 }, o.code), button(o.copied ? 'Copied' : 'Copy', copy, { cls: 'two' })),
    h('div', { class: 'acts' }, h('span', { class: `hint ${left < 60_000 ? 'late' : ''}` }, `Works once, for ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')} more.`), button('Cancel', drop, { cls: 'end', name: 'unoffer' })))
}

const browserRow = b => h('div', { class: 'item', key: b.id }, h('i', { class: `dot ${b.on ? 'on' : ''}` }),
  h('div', { class: 'cut' }, h('div', { class: 'label cut', title: b.name }, b.name), h('div', { class: 'hint cut' }, b.on ? 'Connected now' : `Last seen ${ago(b.seen || b.at)}`)),
  twice(`b${b.id}`, 'Remove', 'Remove it?', () => act(`b${b.id}`, async () => {
    await call('DELETE', `browsers/${encodeURIComponent(b.id)}`)
    await refresh()
    say(`${b.name} can no longer reach this computer.`)
  })))

// ---- Settings

function settingsPane() {
  const { projects, browsers, settings, login, tray, version, name, startedAt, system, agents, line } = s.data
  const set = (k, v) => act(`set${k}`, () => call('PATCH', 'settings', { [k]: v }).then(refresh))
  // Shown at once, so the arrows can run through it.
  const notify = v => {
    settings.notify = v
    draw()
    call('PATCH', 'settings', { notify: v }).catch(e => say(e.message, true)).then(refresh)
  }
  const windows = system === 'win32'
  const opt = (label, hint, control, cls = '') => h('div', { class: `item opt ${cls}` }, h('div', null, h('div', { class: 'label' }, label), h('div', { class: 'hint' }, hint)), control)
  const toggle = (k, on, label, off) => h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': label, disabled: off, onclick: () => set(k, !on) })
  const icon = tray ? null : windows ? "Needs yap's icon by the clock." : 'On Windows for now.'
  const working = agents.filter(a => a.state === 'working' && a.kind !== 'session').length
  const asks = s.busy.has('offer')
  const part = (title, act, ...kids) => h('section', { key: title }, h('header', null, h('h2', null, title), act), kids)
  return [
    h('header', { class: 'who', key: 'who' }, goBack(), h('div', { class: 'title' }, h('h1', { tabindex: -1 }, 'Settings')), h('div', { class: 'tools' }, button('', leave, { cls: 'square shut', icon: 'close', label: 'Close settings', title: 'Close settings' }))),
    h('div', { class: 'page', key: 'page' }, h('div', { class: 'col' },
      part('Projects', !s.adding && button('Add', add, { spot: 'add' }),
        s.adding && addBox(), projects.map(projectRow),
        !projects.length && !s.adding && h('p', { class: 'hint', key: 'none' }, 'None yet. A project is a folder agents may work in.')),
      part('Browsers', !s.offer && !asks && button('Connect', connect, { name: 'offer', spot: 'connect' }),
        line.relay && !line.connected && strip("Can't reach Rinai.", 'Agents here carry on. Your browsers see them again when the line is back.'),
        // The question is outside this window, and may be behind it.
        asks ? h('div', { class: 'offer', key: 'asked', role: 'status' }, h('p', null, h('b', null, 'Answer on your screen.'), ' yap asks there before it lets a browser in. No answer in two minutes is a no.')) : s.offer && offerBox(),
        browsers.map(browserRow),
        h('p', { class: 'hint', key: 'who' }, browsers.length ? 'A connected browser can start agents in your projects and talk to them.' : 'Connect one to start and follow agents here from Rinai, wherever you are.')),
      part('This computer', null,
        opt('Start when I log in', windows ? 'So this computer is there when you open Rinai.' : 'On Windows for now.', toggle('login', login, 'Start when I log in', !windows)),
        opt('Notifications', icon ?? 'When an agent asks, finishes or fails.', choice('Notifications', [['all', 'Everything'], ['asks', 'Questions'], ['off', 'Off']], settings.notify, notify, !tray), 'wrap'),
        opt('Keep the computer awake', icon ?? 'While an agent works. The screen can still turn off.', toggle('awake', settings.awake, 'Keep the computer awake', !tray)),
        opt('Background agents', 'The most that run at once.', h('div', { class: 'step' },
          button('', () => set('spawns', settings.spawns - 1), { icon: 'less', cls: 'square', label: 'One less', off: settings.spawns <= 1, name: 'setspawns' }), h('output', null, String(settings.spawns)), button('', () => set('spawns', settings.spawns + 1), { icon: 'add', cls: 'square', label: 'One more', off: settings.spawns >= 50, name: 'setspawns' }))),
        opt(`yap ${version}`, `On ${name}, running since ${new Date(startedAt).toLocaleString([], now() - startedAt > 86_400_000 ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' })}.${working ? ` Quitting stops ${many(working, 'agent')}.` : ''}`,
          twice('quit', 'Quit yap', 'Quit it?', () => act('quit', async () => {
            await call('POST', 'app/quit')
            s.quit = true
          })))))),
  ]
}

// ---- The whole window

function view() {
  if (s.line === 'out')
    return h('div', { class: 'whole', key: 'out' }, mark(), h('h1', { tabindex: -1 }, 'Open yap again'), h('p', null, 'This window is no longer signed in. Close it, then click the icon by the clock, or type ', h('kbd', null, 'yap app'), ' in a terminal.'))
  if (s.line === 'off')
    return h('div', { class: 'whole off', key: 'off', role: 'status' }, mark(), h('h1', { tabindex: -1 }, s.quit ? 'yap has quit' : 'yap has stopped'), h('p', null, s.quit ? 'You can close this window. To start it again, type ' : s.data?.tray ? 'The icon by the clock brings it back, and this window carries on. If it stays away, type ' : 'This window carries on when yap is back. To start it, type ', h('kbd', null, s.data && s.data.system !== 'win32' ? 'yap start' : 'yap tray'), ' in a terminal.'))
  const pane = !s.data || s.at === 'home' ? null : s.at === 'settings' ? settingsPane : s.at === 'new' ? newPane : agentPane
  return h('div', { class: `frame ${s.at === 'home' ? '' : 'reading'}`, key: 'frame' },
    h('nav', { class: 'side', 'aria-label': 'Agents' }, s.data ? list() : ghosts()),
    h('main', { class: 'main', key: 'main' }, pane && h('div', { class: 'pane', key: s.at === 'agent' ? `a${s.open.id}` : s.at }, pane()),
      s.toast && h('div', { class: `toast ${s.toast.bad ? 'bad' : ''}`, role: 'status', key: `t${s.toast.text}` }, h('span', null, s.toast.text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => ((s.toast = null), draw()) }, glyph('close')))))
}

const ghosts = () => [
  h('header', { class: 'top' }, h('div', { class: 'home' }, mark(), 'yap')),
  h('div', { class: 'scroll', 'aria-busy': 'true', 'aria-label': 'Loading' }, [58, 74, 46, 66].map(w => {
    const g = h('div', { class: 'ghost' }, h('i'), h('i'), h('i'))
    g.style.setProperty('--w', `${w}%`)
    return g
  })),
]

let last = ''
function draw() {
  const had = document.activeElement
  const pane = root.querySelector('.log')
  const down = pane && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40
  const place = `${s.earlier} ${s.line}`
  const paint = () => patch(root, [view()].flat())
  if (place === last) sliding(root, paint)
  else paint()
  last = place
  const next = root.querySelector('.log')
  if (next && (next !== pane || down)) next.scrollTop = next.scrollHeight
  settle(had)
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
  if (['new', 'settings'].includes(at)) s.at = at
  if (at === 'agent' && a && b) Object.assign(s, { at, open: { kind: a, id: b } })
}
draw()
refresh().then(() => {
  const w = s.wanted && s.data?.agents.find(a => a.id === s.wanted || a.id.startsWith(s.wanted))
  if (w) open(w)
  else keep()
})
listen()
setInterval(draw, 30_000)
wide.addEventListener('change', refresh)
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
  if (e.key !== 'Escape' || e.isComposing) return
  // An open list takes the key for itself.
  if (root.querySelector('select:open')) return
  if (s.toast) s.toast = null
  else if (s.adding) s.adding = null
  else if (s.offer && s.at === 'settings') return void drop()
  else if (s.at === 'settings' || (s.at !== 'home' && !wide.matches && !/TEXTAREA|INPUT/.test(e.target.nodeName))) return leave()
  draw()
})
// One window: a new one, from the icon or a notification, takes over from the one before it.
if (!demo && matchMedia('(display-mode: standalone), (display-mode: minimal-ui)').matches) {
  const others = new BroadcastChannel('yap')
  others.onmessage = () => close()
  others.postMessage('here')
  // Once: a window from before there was a list beside the agent opens as narrow as it was left.
  if (!localStorage.getItem('yap-wide')) {
    localStorage.setItem('yap-wide', '1')
    if (!wide.matches) resizeTo(1080, 760)
  }
}
