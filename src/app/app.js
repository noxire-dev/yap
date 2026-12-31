import { h, memo, patch } from './dom.js'
import { glyph, mark } from './glyphs.js'
import { bare, prose } from './words.js'

const query = new URLSearchParams(location.search)
const demo = query.has('demo') ? await import('./demo.js').then(m => m.play(query.get('demo'))) : null
const root = document.getElementById('app')

// ---- What the page knows

/**
 * `at`: 'home' (nobody needs you, or one question), 'said', 'settings', and under it 'relay' (`relay`: which), 'connect',
 * 'code', 'projects', 'project' (`project`: which), 'friend' (`friend`: which), 'meet' (invite one or join one). `data`: /api/app's answer, the last one there was. `line`: 'loading' |
 * 'on' | 'off' (yap has stopped) | 'out' (not signed in). `q`: the question that is up; it stays until it is answered.
 */
const s = { data: null, line: 'loading', at: 'home', q: null, sent: 0, said: null, whole: new Set(), relay: null, project: null, friend: null, invite: null, meet: 'invite', offer: null, form: {}, adding: null, toast: null, sure: null, box: false, busy: new Set(), edits: {} }
/** What was typed and not sent, so looking elsewhere loses nothing. */
const drafts = new Map()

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
  let res
  try {
    res = await fetch(`/api/${path}`, { method, headers: { 'x-yap-page': await signed(method, `/api/${path}`) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  } catch {
    lost()
    throw Object.assign(new Error("yap isn't answering."), { said: true })
  }
  if (res.status === 403) {
    s.line = 'out'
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

// ---- Keeping up with yap

let reading = false, again = false
async function refresh() {
  if (reading) return void (again = true)
  reading = true
  try {
    const began = s.data?.startedAt
    const were = s.data?.friends ?? []
    s.data = await call('GET', 'app')
    const left = !s.busy.has('unfriend') && were.find(f => !f.ended && !s.data.friends.some(x => x.id === f.id && !x.ended))
    if (left) say(`${left.name} ended the connection.`)
    back()
    const o = s.offer
    // A code lives in yap's memory only.
    if (o?.code && began && s.data.startedAt !== began) s.offer = { ...o, code: null, dead: true }
    const fresh = o?.code && relay(o.relay)?.browsers.find(b => !o.had.includes(b.id))
    if (fresh) {
      s.offer = null
      if (s.at === 'code') go('relay', { relay: o.relay })
      say(`${fresh.name} is connected.`)
    }
    const i = s.invite
    if (i?.text && began && s.data.startedAt !== began) s.invite = null
    const met = i?.text && s.data.friends.find(f => !i.had.includes(f.id))
    if (met) {
      s.invite = null
      if (s.at === 'meet') go('friend', { friend: met.id })
      say(`${met.name} is connected.`)
    }
    if (['said', 'home'].includes(s.at)) s.said = await call('GET', 'said')
  } catch {
    if (s.line === 'loading') s.line = 'off'
  } finally {
    reading = false
    draw()
    if (again) (again = false), refresh()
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

const relay = url => s.data?.relays.find(r => r.relay === url)
/** Where Back leads. */
const UP = { said: 'home', waiting: 'home', settings: 'home', relay: 'settings', connect: 'settings', code: 'settings', projects: 'settings', project: 'projects', friend: 'home', meet: 'home' }

function go(at, more = {}) {
  // A word is about where it was said: it doesn't follow the person elsewhere.
  if (!away) s.toast = null
  Object.assign(s, { at, sure: null, adding: null }, more)
  // The address carries the place, replaced and never added to: a window with one page in its past may close itself.
  const what = at === 'relay' ? s.relay : at === 'project' ? s.project : at === 'friend' ? s.friend : ''
  history.replaceState(null, '', `${location.pathname}${location.search}#${at}${what ? `/${encodeURIComponent(what)}` : ''}`)
  draw()
  root.querySelector('.scroll')?.scrollTo(0, 0)
  if (at === 'said' || (at === 'home' && !s.said)) refresh()
}
function up() {
  if (s.at === 'code') return drop()
  go(UP[s.at] ?? 'home')
}

// ---- Small pieces

const now = () => demo?.now ?? Date.now()
function age(at) {
  const m = Math.floor((now() - at) / 60_000)
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}
const ago = at => (age(at) === 'now' ? 'just now' : `${age(at)} ago`)
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`
const listed = names => (names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names).join(', ').replace(/, ([^,]*)$/, ' and $1')
/** A path as a person says it: from their own folder. */
const short = path => path.replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+(?=[\\/])/, '~')

const button = (label, on, o = {}) =>
  h('button', { type: 'button', class: `btn ${o.cls ?? ''}`, onclick: on, disabled: o.off, 'aria-disabled': s.busy.has(o.name) && 'true', title: o.title, 'aria-label': o.label, key: o.key }, o.icon && glyph(o.icon), label && h('span', null, label))

/** Asks once more in its own place before it does what can't be undone. */
function twice(name, label, sure, on, o = {}) {
  const armed = s.sure === name
  return h('button', {
    type: 'button', class: `btn two ${armed ? 'sure' : ''} ${o.cls ?? ''}`, 'aria-disabled': s.busy.has(name) && 'true', key: name,
    onclick: () => (armed ? on() : ((s.sure = name), draw(), setTimeout(() => s.sure === name && ((s.sure = null), draw()), 5000))),
    onblur: () => armed && ((s.sure = null), draw()),
  }, h('span', null, armed ? sure : label))
}

/** One of a few: a single stop for Tab, and the arrows move the choice. */
const choice = (label, list, value, on, off) =>
  h('div', { class: 'pick', role: 'radiogroup', 'aria-label': label }, list.map(([v, text], i) =>
    h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(v === value), disabled: off, tabindex: v === value ? 0 : -1,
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

const strip = (bold, rest) => h('p', { class: 'strip', role: 'status', key: 'strip' }, h('b', null, bold), ' ', rest)
const page = (title, ...kids) => [
  h('header', { class: 'top', key: 'top' }, h('button', { type: 'button', class: 'back', onclick: up, 'aria-label': `Back from ${title}` }, glyph('back'), h('h1', { class: 'cut' }, title)),
    // It asks from wherever you are, in a place of its own.
    questions().length > 0 && h('button', { type: 'button', class: 'asks', onclick: () => go('home') }, many(questions().length, 'question'))),
  h('div', { class: 'scroll', key: s.at }, kids),
]
const row = (label, hint, on, o = {}) =>
  h('button', { type: 'button', class: 'row', onclick: on, key: o.key ?? label }, o.dot !== undefined && h('i', { class: `dot ${o.dot ? 'on' : o.rest ? 'rest' : ''}` }), h('div', { class: 'cut' }, h('div', { class: 'label cut' }, label), h('div', { class: 'hint cut' }, hint)), glyph('go'))
const part = (title, ...kids) => h('section', { key: title }, h('h2', null, title), kids)

// ---- Home: nobody needs you, or one question

/** What waits for the person, the longest wait first. */
/** What agents asked in their own terminals, where their turn ended. */
const wanting = () => (s.data?.agents ?? []).filter(a => a.wants).sort((a, b) => a.at - b.at).map(a => ({ id: `here ${a.id}`, text: a.wants, agent: a, here: true }))
const questions = () => (s.data?.agents ?? []).filter(a => a.asks.length).sort((a, b) => a.at - b.at).flatMap(a => a.asks.map(q => ({ ...q, agent: a })))

function home() {
  const all = questions()
  const top = (s.q && [...all, ...wanting()].find(q => q.id === s.q)) || all[0]
  s.q = top?.id ?? null
  const down = s.data.relays.filter(r => !r.connected)
  const head = h('header', { class: 'top', key: 'top' }, mark(),
    down.length > 0 && h('button', { type: 'button', class: 'down', onclick: () => (down.length === 1 ? go('relay', { relay: down[0].relay }) : go('settings')) }, `Can't reach ${down.length === 1 ? down[0].name : `${down.length} apps`}`),
    h('button', { type: 'button', class: 'gear', onclick: () => go('settings'), 'aria-label': 'Settings', title: 'Settings' }, glyph('settings')))
  return [head, top ? ask(top, top.here ? [top] : all) : quiet()]
}

function quiet() {
  const { agents } = s.data
  const at = agents.filter(a => a.state === 'working')
  const where = [...new Set(at.map(a => a.project))]
  const wants = wanting()
  return h('div', { class: 'quiet', key: 'quiet' },
    h('h1', { tabindex: -1 }, now() - s.sent < 6000 ? 'Answer sent.' : wants.length ? `${many(wants.length, 'agent waits', 'agents wait')} for you.` : 'Nobody needs you.'),
    h('p', null, at.length ? `${many(at.length, 'agent is', 'agents are')} working in ${listed(where)}.` : agents.length ? 'No agent is working right now.' : 'Open Claude Code, Codex or Cursor as you always do. yap hears them by itself.'),
    wants.length > 0 && h('section', { class: 'people', key: 'wants' }, wants.map(w => row(`${bare(w.agent.name)}, in ${w.agent.project}`, bare(w.text.split('\n')[0]), () => ((s.q = w.id), draw()), { key: w.id }))),
    h('section', { class: 'people', key: 'people' }, friendRows(),
      h('button', { type: 'button', class: 'row plus', onclick: () => meet(), key: 'meet' }, glyph('add'), h('div', { class: 'cut' }, h('div', { class: 'label cut' }, s.data.friends.length ? 'Connect another friend' : 'Connect a friend'), !s.data.friends.length && h('div', { class: 'hint cut' }, 'Your agents and theirs, on one project'))),
      unread().length > 0 && row(`${many(unread().length, 'message')} ${unread().length === 1 ? 'waits' : 'wait'}`, `For ${listed([...new Set([...unread()].sort((a, b) => (a.to === 'next') - (b.to === 'next')).map(whom))])}`, () => go('waiting'), { key: 'waiting' })),
    s.said?.length > 0 && h('section', { class: 'latest', key: 'latest' },
      h('div', { class: 'split' }, h('h2', null, 'What they said'), h('button', { type: 'button', class: 'more', onclick: () => go('said') }, 'See all')),
      h('ol', { class: 'said' }, s.said.slice(0, 3).map(m => h('li', { key: `${m.at} ${m.from} ${m.to}` }, talk(m), h('p', { class: 'clip' }, bare(m.text.trim().split('\n')[0])))))))
}

// ---- What waits for somebody who is not there

const unread = () => (s.data.waiting ?? []).filter(w => !w.read)
const place = w => s.data.projects.find(p => p.path.replace(/\\/g, '/').toLowerCase() === w.repo.toLowerCase())?.name ?? w.repo.split('/').at(-1)
const whom = w => (w.to === 'next' ? `the next agent in ${place(w)}` : w.to)
function waitingPage() {
  const all = s.data.waiting ?? []
  const read = all.filter(w => w.read).sort((a, b) => b.read.at - a.read.at)
  const who = w => w.from.replace(/^session @/, '').replace(/^an unverified local process$/, 'A program').replace(/^the user.*/, 'You')
  const item = w => {
    const long = w.text.length > 180 || w.text.split('\n').length > 4
    const whole = s.whole.has(w.id)
    return h('li', { key: w.id },
      h('div', { class: 'meta' }, h('div', { class: 'cut' }, h('b', null, who(w)), ` to ${whom(w)}`), h('div', { class: 'when' }, w.read ? `read by ${w.read.by}, ${ago(w.read.at)}` : ago(w.at))),
      whole ? h('div', { class: 'words' }, prose(w.text)) : h('p', { class: long ? 'clip' : '' }, w.text.split(/\s*\n\s*/).map(bare).join('\n')),
      h('div', { class: 'under' },
        long && h('button', { type: 'button', class: 'more', 'aria-expanded': String(whole), onclick: () => (whole ? s.whole.delete(w.id) : s.whole.add(w.id), draw()) }, whole ? 'Show less' : 'Show all'),
        !w.read && h('button', { type: 'button', class: 'more', 'aria-disabled': s.busy.has(w.id) && 'true', 'aria-label': `Take back the message from ${who(w)}`, onclick: () => act(w.id, async () => (await call('DELETE', `waiting/${w.id}`), await refresh(), say('Taken back.'))) }, 'Take back')))
  }
  return page('Waiting to be read',
    h('p', { class: 'hint', key: 'what' }, 'One agent reads each of these, as soon as it starts. What is for a friend goes to them when their computer is on.'),
    unread().length ? h('ol', { class: 'said', key: 'said' }, unread().map(item)) : h('p', { class: 'none', key: 'none' }, 'Nothing waits.'),
    read.length > 0 && part('Read this week', h('ol', { class: 'said' }, read.slice(0, 20).map(item))))
}

// ---- Friends

const friend = id => s.data?.friends.find(f => f.id === id)
const both = f => f.projects.filter(p => p.mine && p.theirs)
function friendly(f) {
  if (f.ended) return 'Ended the connection'
  if (!f.on) return 'Not here right now'
  if (!f.projects.some(p => p.mine || p.theirs)) return 'Connected, no project shared yet'
  if (!both(f).length) return f.projects.some(p => p.theirs) ? `Shares ${listed(f.projects.filter(p => p.theirs).map(p => p.name))} with you` : 'Has not shared it back yet'
  return f.sessions.length ? `${many(f.sessions.length, 'agent')} in ${listed([...new Set(f.sessions.map(x => x.project))])}` : `Here, no agent open in ${listed(both(f).map(p => p.name))}`
}
const friendRows = () => s.data.friends.map(f => row(f.name, friendly(f), () => go('friend', { friend: f.id }), { dot: f.on, rest: !f.ended, key: f.id }))

function meet(which = 'invite') {
  s.form = { me: s.data.me, share: s.form.share ?? s.data.projects[0]?.id }
  go('meet', { meet: which })
}

function meetPage() {
  const i = s.invite
  if (i && !i.text) return page('Connect a friend', strip('Answer on your screen.', 'yap asks there before anybody gets in. No answer in two minutes is a no.'), h('div', { class: 'acts', key: 'acts' }, button('Cancel', uninvite)))
  if (i) return invitePage(i)
  const { projects } = s.data
  const joining = s.meet === 'join'
  const chosen = projects.find(p => p.id === Number(s.form.share)) ?? projects[0]
  const ask = async (name, fn) => {
    s.form.error = ''
    if (!s.form.me?.trim()) return (s.form.error = 'Type your name, so your friend knows who it is.'), draw()
    if (s.busy.has(name)) return
    s.busy.add(name)
    draw()
    try {
      await fn()
    } catch (e) {
      if (e.code === 'declined') say('Not connected.')
      else s.form.error = e.message
    } finally {
      s.busy.delete(name)
      draw()
    }
  }
  const invite = () => chosen && ask('invite', async () => {
    const mine = (s.invite = { project: chosen.name, had: s.data.friends.map(f => f.id) })
    draw()
    try {
      const { invite, until } = await call('POST', 'friends/invite', { project: chosen.id, me: s.form.me })
      if (s.invite === mine) Object.assign(mine, { text: invite, until }), tick()
    } catch (e) {
      if (s.invite !== mine) return
      s.invite = null
      throw e
    }
  })
  const join = () => ask('join', async () => {
    if (!s.form.invite?.trim()) throw new Error('Paste the invite your friend sent you.')
    const f = await call('POST', 'friends/join', { invite: s.form.invite, me: s.form.me })
    s.form = {}
    await refresh()
    go('friend', { friend: f.id })
    say(`${f.name} is connected.`)
  })
  const wait = s.busy.has('join')
  return page('Connect a friend',
    choice('How', [['invite', 'Invite a friend'], ['join', 'I have an invite']], s.meet, v => ((s.meet = v), (s.form.error = ''), draw()), wait),
    joining
      ? h('div', { class: 'field', key: 'invite' }, h('label', { for: 'f-invite' }, 'Their invite'), h('textarea', { id: 'f-invite', class: 'paste mono', spellcheck: 'false', readonly: wait, value: s.form.invite ?? '', placeholder: 'yap-friend.…', oninput: e => (s.form.invite = e.target.value) }))
      : projects.length
        ? h('div', { class: 'field', key: 'share' }, h('label', { for: 'f-share' }, 'Project to share'), h('select', { id: 'f-share', onchange: e => ((s.form.share = e.target.value), draw()) }, projects.map(p => h('option', { value: p.id, selected: p.id === chosen.id }, p.name))), h('div', { class: 'hint' }, 'Your friend needs a clone or a fork of it.'))
        : h('div', { class: 'acts', key: 'none' }, button('Add a project first', () => go('projects'), { cls: 'main' })),
    field('me', 'Your name', 'What your friend and their agents see.', 'Sam', { enter: joining ? join : invite }),
    s.form.error && h('p', { class: 'wrong', role: 'alert', key: 'wrong' }, s.form.error),
    wait && strip('Answer on your screen.', 'yap asks there before it connects.'),
    (joining || projects.length > 0) && h('div', { class: 'acts', key: 'acts' }, joining ? button('Connect', join, { cls: 'main', name: 'join' }) : button('Make an invite', invite, { cls: 'main', name: 'invite' })),
    h('p', { class: 'hint', key: 'what' }, 'Agents in the shared project see each other and send messages. A friend sees what yours are doing there and which files they changed, but can’t start them, open a file or see your other projects. The relay in between can read none of it.'))
}
/** As in src/install.ts. */
const INSTALLER = `   Windows, in PowerShell: irm https://raw.githubusercontent.com/noxire-dev/yap/main/install.ps1 | iex
   Mac or Linux, in a terminal: curl -fsSL https://raw.githubusercontent.com/noxire-dev/yap/main/install.sh | sh`
function invitePage(i) {
  const left = Math.max(0, i.until - now())
  if (!left) return page('Connect a friend', h('p', { key: 'over' }, 'That invite has run out.'), h('div', { class: 'acts', key: 'acts' }, button('Make a new one', () => ((s.invite = null), meet()), { cls: 'main' })))
  const copy = () => navigator.clipboard.writeText(i.text).then(() => ((i.copied = true), draw(), setTimeout(() => ((i.copied = false), draw()), 2000)), () => say('Select the invite and copy it.', true))
  const steps = `1. If you don't have yap, install it.\n${INSTALLER}\n2. Join: yap join ${i.text}\n   Or in yap's window: Connect a friend, then I have an invite, and paste this message.`
  const copySteps = () => navigator.clipboard.writeText(steps).then(() => say('Copied, with how to install yap.'), () => say('Select the invite and copy it.', true))
  return page(`Share ${i.project}`,
    h('p', { key: 'how' }, 'Send this to your friend. In their yap they choose Connect a friend, then I have an invite. No yap there yet? Send it with the install steps.'),
    h('output', { class: 'code one', tabindex: 0, key: 'code' }, i.text),
    h('div', { class: 'acts', key: 'acts' }, button(i.copied ? 'Copied' : 'Copy', copy, { cls: 'main' }), button('With install steps', copySteps), button('Cancel', uninvite)),
    h('p', { class: 'hint', key: 'left' }, `Works once, for ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')} more. Whoever uses it first is let in, so send it to your friend only.`))
}
/** Closes the invite, and ends it. */
function uninvite() {
  const i = s.invite
  s.invite = null
  draw()
  if (i) act('uninvite', async () => {
    await call('DELETE', 'friends/invite')
    if (i.text) say('That invite no longer works.')
  })
}

function friendPage() {
  const f = friend(s.friend)
  if (!f) return page('Friend', h('p', { class: 'hint', key: 'gone' }, 'You are no longer connected.'))
  const known = f.projects.filter(p => p.id === null)
  const rows = s.data.projects.map(p => ({ ...p, ...(f.projects.find(x => x.id === p.id) ?? { mine: false, theirs: false }), id: p.id })).sort((a, b) => b.mine + b.theirs - a.mine - a.theirs)
  const hint = p => (p.mine && p.theirs ? 'You both share it' : p.mine ? `Waiting for ${f.name} to share it` : p.theirs ? `${f.name} shares it with you` : 'Not shared')
  const waiting = [...s.busy].some(b => b.startsWith('share'))
  return page(f.name,
    h('div', { class: 'state', key: 'state' }, h('i', { class: `dot ${f.on ? 'on' : f.ended ? '' : 'rest'}` }), h('div', { class: 'cut' }, h('div', { class: 'label' }, f.ended ? 'Ended the connection' : f.on ? 'Here now' : 'Not here right now'), h('div', { class: 'hint' }, f.ended ? 'Ask for a new invite to connect again.' : f.on ? 'Tell an agent to ask theirs something.' : f.waiting ? `${many(f.waiting, 'message')} for them ${f.waiting === 1 ? 'waits' : 'wait'} here and ${f.waiting === 1 ? 'goes' : 'go'} by ${f.waiting === 1 ? 'itself' : 'themselves'}.` : 'What your agents write waits here and goes by itself.'))),
    f.sessions.length > 0 && part('Their agents', f.sessions.map((x, n) => h('div', { class: 'item', key: `s${n}` }, h('div', { class: 'cut' }, h('div', { class: 'label cut mono' }, `@${f.slug}/${x.name}`), h('div', { class: 'hint cut' }, x.doing || `${x.busy ? 'Working' : 'Open'} in ${x.project}`))))),
    waiting && strip('Answer on your screen.', 'yap asks there before it changes what they can do.'),
    !f.ended && part('Projects',
      known.map(p => h('div', { class: 'item', key: p.key }, h('div', { class: 'cut' }, h('div', { class: 'label cut' }, p.name), h('div', { class: 'hint' }, 'You have no copy of it in yap.')), button('Add yours', () => ((s.mine = { friend: f.id, key: p.key, name: p.name }), (s.adding = null), draw())))),
      s.mine?.friend === f.id && known.some(p => p.key === s.mine.key) && h('div', { class: 'mine', key: 'mine' }, h('p', { class: 'hint' }, `Which folder is your ${s.mine.name}? Adding it shares it with ${f.name}.`), addBox()),
      rows.map(p => h('div', { class: 'item', key: `p${p.id}` }, h('div', { class: 'cut' }, h('div', { class: 'label cut' }, p.name), h('div', { class: 'hint cut' }, hint(p))),
        h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(p.mine), 'aria-label': `Share ${p.name}`, disabled: waiting, onclick: () => act(`share${p.id}`, () => call('POST', `friends/${encodeURIComponent(f.id)}/share`, { project: p.id, on: !p.mine }).then(refresh)) })))),
    !f.ended && rows.some(p => p.mine) && part('Work together',
      h('p', { class: 'hint', key: 'what' }, `When ${f.name}’s agents ask yours for something, yours do it without asking you first. Pushing, merging and deleting still wait for you. Your agents are told this, not held to it, so turn it on only for somebody you would let use this computer.`),
      rows.filter(p => p.mine).map(p => h('div', { class: 'item', key: `t${p.id}` }, h('div', { class: 'cut' }, h('div', { class: 'label cut' }, p.name), h('div', { class: 'hint' }, `${p.together ? 'Yours do what theirs ask' : 'Yours ask you first'}. ${p.open ? `${f.name}’s do what yours ask` : `${f.name}’s ask ${f.name} first`}.`)),
        h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(!!p.together), 'aria-label': `Work together on ${p.name}`, disabled: waiting, onclick: () => act(`share-together${p.id}`, () => call('POST', `friends/${encodeURIComponent(f.id)}/together`, { project: p.id, on: !p.together }).then(refresh)) })))),
    h('div', { class: 'acts', key: 'leave' }, twice('unfriend', f.ended ? 'Remove' : 'Disconnect', 'Yes, disconnect', () => act('unfriend', async () => {
      await call('DELETE', `friends/${encodeURIComponent(f.id)}`)
      go('home')
      await refresh()
      say(`${f.name} is disconnected.`)
    }), { cls: 'risk' })))
}

function ask({ id, text, agent, here }, all) {
  const key = `answer ${id}`
  const busy = s.busy.has(key)
  const send = async () => {
    const field = root.querySelector('.ask textarea')
    const words = field.value.trim()
    if (busy) return
    if (!words) return field.focus()
    await act(key, async () => {
      const got = await call('POST', `agents/${agent.kind}/${encodeURIComponent(agent.id)}/say`, { text: words, ...(here ? {} : { re: id }) })
      drafts.delete(key)
      s.q = null
      s.sent = now()
      if (got?.read === false) say(`${bare(agent.name)} reads it when you next type to it in its own window.`)
      setTimeout(draw, 6100)
      await refresh()
    })
  }
  const others = all.length - 1
  return h('div', { class: 'ask', key: id },
    h('div', { class: 'who' }, h('div', { class: 'cut', title: bare(agent.name) }, bare(agent.name)), h('div', { class: 'cut' }, `${here ? 'asked in its own window' : 'asks you'}, in ${agent.project}`)),
    h('div', { class: `q ${text.length > 420 ? 'tiny' : text.length > 150 ? 'small' : ''}`, tabindex: text.length > 150 ? 0 : null }, memo('q', text, () => h('div', null, prose(text)))),
    h('textarea', {
      rows: 2, readonly: busy, value: drafts.get(key) ?? '', placeholder: 'Your answer', 'aria-label': 'Your answer',
      oninput: e => drafts.set(key, e.target.value),
      onkeydown: e => e.key === 'Enter' && !e.shiftKey && !e.isComposing && (e.preventDefault(), send()),
    }),
    h('div', { class: 'acts' }, button(busy ? 'Sending' : 'Answer', send, { cls: 'main', name: key }),
      here && button('Back', () => ((s.q = null), draw())),
      others > 0 && button(`Next, ${others} more`, () => ((s.q = all[(all.findIndex(q => q.id === id) + 1) % all.length].id), draw()))))
}

// ---- What they said

const named = n => n === 'next' ? 'the next agent' : (/^[0-9a-f]{8}$/.test(n) ? `session ${n}` : n)
const DOES = { say: 'to', question: 'asked', blocker: 'is stuck, to', start: 'started', end: 'reported to' }
const talk = m => h('div', { class: 'meta' }, h('span', { class: 'cut' }, h('b', null, named(m.from)), ` ${DOES[m.kind] ?? 'to'} `, h('b', null, m.to.length > 2 ? `${m.to.length} agents` : m.to.map(named).join(' and '))), h('span', { class: 'when' }, `${m.project}, ${age(m.at)}`))
function said() {
  if (!s.said) return page('What they said', h('p', { class: 'hint', key: 'wait' }, 'Loading'))
  return page('What they said',
    !s.said.length && h('p', { class: 'none', key: 'none' }, 'Nothing yet. What agents tell each other, and you, shows up here.'),
    h('ol', { class: 'said', key: 'said' }, s.said.map(m => {
      const key = `${m.at} ${m.from} ${m.to}`
      const long = m.text.length > 180 || m.text.split('\n').length > 4
      const whole = s.whole.has(key)
      return h('li', { key },
        talk(m),
        whole ? memo('words', m.text, () => h('div', { class: 'words' }, prose(m.text))) : h('p', { class: long ? 'clip' : '' }, m.text.split(/\s*\n\s*/).map(bare).join('\n')),
        long && h('button', { type: 'button', class: 'more', 'aria-expanded': String(whole), onclick: () => (whole ? s.whole.delete(key) : s.whole.add(key), draw()) }, whole ? 'Show less' : 'Show all'))
    })))
}

// ---- Settings: connections

const RINAI = 'https://yap.rinai.dev'
const state = r => (!r.connected ? "Can't reach it. Trying again." : r.browsers.length ? `Connected, ${many(r.browsers.length, 'browser')}` : 'Connected, no browser yet')
const busyBox = () => strip('Answer on your screen.', 'yap asks there before it lets a browser in. No answer in two minutes is a no.')

/** Asks for a code, for one more browser of an app. What goes wrong is said where it was asked. */
async function connect(url, appPage) {
  if (s.busy.has('offer')) return
  const from = s.at
  const mine = (s.offer = { relay: url })
  s.form.error = ''
  s.busy.add('offer')
  go('code')
  try {
    const got = await call('POST', 'browsers/offer', { relay: url, page: appPage || undefined })
    if (s.offer !== mine) return
    s.offer = { ...got, had: (relay(got.relay)?.browsers ?? []).map(b => b.id) }
    s.form = {}
    tick()
    // Until the code is out the connection is not in what this page last read.
    refresh()
  } catch (e) {
    if (s.offer !== mine) return
    s.offer = null
    go(from === 'code' ? 'settings' : from)
    if (e.code === 'declined') say('Not connected.')
    else if (s.at === 'connect') s.form.error = e.message
    else if (!e.said) say(e.message, true)
  } finally {
    s.busy.delete('offer')
    draw()
  }
}
/** Closes the code, and ends it: whoever has it can no longer use it. */
function drop() {
  const o = s.offer
  s.offer = null
  go(o && relay(o.relay) ? 'relay' : 'settings', { relay: o?.relay })
  if (!o || o.dead || o.until <= now()) return
  act('unoffer', async () => {
    await call('DELETE', 'browsers/offer')
    if (o.code) say('That code no longer works.')
  })
}
let ticking
function tick() {
  clearInterval(ticking)
  ticking = setInterval(() => (s.offer || s.invite ? draw() : clearInterval(ticking)), 1000)
}

function codePage() {
  const o = s.offer
  if (!o) return page('Connect', h('p', { class: 'hint', key: 'gone' }, 'There is no code out.'))
  if (!o.code && !o.dead) return page('Connect', busyBox(), h('div', { class: 'acts', key: 'acts' }, button('Cancel', drop)))
  const left = o.dead ? 0 : Math.max(0, o.until - now())
  if (!left)
    return page(`Connect ${o.name}`, h('p', { key: 'over' }, o.dead ? 'That code ended when yap started again.' : 'That code has run out.'), h('div', { class: 'acts', key: 'acts' }, button('Make a new one', () => connect(o.relay), { cls: 'main', name: 'offer' })))
  const copy = () => navigator.clipboard.writeText(o.code).then(() => ((o.copied = true), draw(), setTimeout(() => ((o.copied = false), draw()), 2000)), () => say('Select the code and copy it.', true))
  return page(`Connect ${o.name}`,
    o.link && h('div', { class: 'acts', key: 'open' }, button(`Open ${o.name}`, () => act('openlink', () => call('POST', 'browsers/open')), { cls: 'main', name: 'openlink' })),
    h('p', { key: 'how' }, o.link ? 'Or paste this code in another browser, where the app asks for it.' : 'Paste this code where the app asks for it.'),
    h('output', { class: 'code', tabindex: 0, key: 'code' }, o.code),
    h('div', { class: 'acts', key: 'acts' }, button(o.copied ? 'Copied' : 'Copy the code', copy, { cls: o.link ? '' : 'main' }), button('Cancel', drop, { name: 'unoffer' })),
    h('p', { class: 'hint', key: 'left' }, `Works once, for ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')} more. Keep it to yourself.`))
}

const field = (key, label, hint, example, extra = {}) =>
  h('div', { class: 'field', key }, h('label', { for: `f-${key}` }, label), h('input', { id: `f-${key}`, type: 'text', spellcheck: 'false', autocomplete: 'off', value: s.form[key] ?? '', placeholder: example, oninput: e => (s.form[key] = e.target.value), onkeydown: e => e.key === 'Enter' && extra.enter?.(), 'aria-describedby': `h-${key}`, 'aria-invalid': extra.bad && 'true' }), h('div', { class: 'hint', id: `h-${key}` }, hint))
/** An address as a person types it. */
const address = v => (v = (v ?? '').trim()) && (/^\w+:\/\//.test(v) ? v : `${/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(v) ? 'http' : 'https'}://${v}`)

function connectPage() {
  const send = () => {
    const url = address(s.form.relay)
    if (!url) return (s.form.error = 'Type the address of its relay.'), draw()
    connect(url, address(s.form.page))
  }
  return page('Connect an app',
    !relay(RINAI) && part('Rinai', row('Connect Rinai', 'Your tasks, with the agents on this computer', () => connect(RINAI), { key: 'rinai' })),
    part(relay(RINAI) ? 'Any app with a yap relay' : 'Another app',
      field('relay', 'Relay', 'The app’s maker tells you this, or you run your own.', 'relay.example.com', { enter: send, bad: s.form.error }),
      field('page', 'Page, if it has one', 'yap opens it with the code already in it.', 'example.com/connect', { enter: send }),
      s.form.error && h('p', { class: 'wrong', role: 'alert', key: 'wrong' }, s.form.error),
      h('div', { class: 'acts', key: 'acts' }, button('Connect', send, { cls: 'main', name: 'offer' }))),
    h('p', { class: 'hint', key: 'trust' }, 'An app you connect can start agents in your projects and talk to them as you. The relay in between can read none of it.'),
    h('p', { class: 'hint', key: 'build' }, h('a', { href: 'https://github.com/noxire-dev/yap/blob/main/docs/apps.md', target: '_blank', rel: 'noreferrer' }, 'Build an app on yap')))
}

function relayPage() {
  const r = relay(s.relay)
  if (!r) return page('Connection', h('p', { class: 'hint', key: 'gone' }, 'This computer is not connected to it.'))
  return page(r.name,
    h('div', { class: 'state', key: 'state' }, h('i', { class: `dot ${r.connected ? 'on' : ''}` }), h('div', { class: 'cut' }, h('div', { class: 'label' }, r.connected ? 'Connected' : "Can't reach it"), h('div', { class: 'hint cut', title: r.relay }, r.connected ? r.relay : 'Trying again. Your agents carry on.'))),
    r.page && h('div', { class: 'acts', key: 'open' }, button(`Open ${r.name}`, () => act('browse', () => call('POST', 'app/browse', { url: r.page })), { name: 'browse' })),
    part('Browsers', !r.browsers.length && h('p', { class: 'hint', key: 'none' }, 'None yet. Add one to use the app with this computer.'),
      r.browsers.map(b => h('div', { class: 'item', key: b.id }, h('div', { class: 'cut' }, h('div', { class: 'label cut', title: b.name }, b.name), h('div', { class: 'hint cut' }, b.on ? 'Here now' : `Last here ${ago(b.seen || b.at)}`)),
        twice(`b${b.id}`, 'Remove', 'Remove it?', () => act(`b${b.id}`, async () => {
          await call('DELETE', `browsers/${encodeURIComponent(b.id)}`)
          await refresh()
          say(`${b.name} can no longer reach this computer.`)
        })))),
      h('div', { class: 'acts', key: 'acts' }, button('Add a browser', () => connect(r.relay), { cls: r.browsers.length ? '' : 'main', name: 'offer' }))),
    part('Disconnect', h('p', { class: 'hint', key: 'what' }, `${r.browsers.length ? `${r.browsers.length === 1 ? 'Its browser' : `Its ${r.browsers.length} browsers`} will no longer reach this computer. ` : ''}Your other connections stay.`),
      h('div', { class: 'acts', key: 'acts' }, twice('leave', `Disconnect ${r.name.length > 22 ? 'it' : r.name}`, 'Yes, disconnect', () => act('leave', async () => {
        const { told } = await call('DELETE', 'bridge', { relay: r.relay })
        go('settings')
        await refresh()
        say(`${r.name} is disconnected.${told === false ? " It couldn't be told, but nothing gets through any more." : ''}`)
      }), { cls: 'risk' }))))
}

// ---- Settings: projects

const FOLDER = {
  no_path: () => 'Give the whole path, from the drive or the root on.',
  no_folder: () => 'There is no folder there.',
  not_folder: () => 'That is a file. Choose the folder it is in.',
}
const pickFolder = () => act('pick', async () => {
  const { path } = await call('POST', 'projects/pick')
  if (path) await addPath(path)
})
async function addPath(path, init = false) {
  try {
    if (!path) throw Object.assign(new Error(), { code: 'no_path' })
    const p = await call('POST', 'projects', { path, init })
    s.adding = null
    drafts.delete('path')
    await refresh()
    const mine = s.mine
    s.mine = null
    if (mine && s.at === 'friend') {
      const same = friend(mine.friend)?.projects.find(x => x.key === mine.key)?.id === p.id
      if (!same) return say(`${p.name} is added, but it is not the ${mine.name} your friend shares: its git history starts elsewhere.`, true)
      await call('POST', `friends/${encodeURIComponent(mine.friend)}/share`, { project: p.id, on: true })
      return void (await refresh(), say(`${p.name} is shared.`))
    }
    say(`${p.name} is added.`)
  } catch (e) {
    if (e.code === 'no_history' && !init) s.adding = { path, init: true }
    else if (FOLDER[e.code]) (s.adding = { error: FOLDER[e.code]() }), drafts.set('path', path)
    else throw e
    draw()
  }
}
function addBox() {
  const a = s.adding ?? {}
  if (a.init)
    return h('div', { class: 'add', key: 'init' },
      h('p', null, h('b', null, 'This folder has no git history yet.'), ' Agents work on a copy git makes from it. Start one with what is in the folder now? Your files stay as they are.'), h('p', { class: 'hint mono' }, a.path),
      h('div', { class: 'acts' }, button('Start and add', () => act('add', () => addPath(a.path, true)), { cls: 'main', name: 'add' }), button('Cancel', () => ((s.adding = null), draw()))))
  const typed = () => act('add', () => addPath((drafts.get('path') ?? '').trim()))
  return h('div', { class: 'add', key: 'add' },
    h('div', { class: 'acts' }, button(s.busy.has('pick') ? 'Choose it in the box that opened' : 'Add a folder', pickFolder, { cls: 'main', icon: 'folder', name: 'pick' })),
    h('div', { class: 'write' }, h('input', { type: 'text', 'aria-label': "Or the folder's path", placeholder: 'Or paste its path', spellcheck: 'false', 'aria-invalid': a.error && 'true', value: drafts.get('path') ?? '', oninput: e => drafts.set('path', e.target.value), onkeydown: e => e.key === 'Enter' && typed() }), button('Add', typed, { name: 'add' })),
    a.error && h('p', { class: 'wrong', role: 'alert', key: 'wrong' }, a.error))
}
const projectsPage = () => page('Projects',
  h('p', { class: 'hint', key: 'what' }, 'Folders where an app you connected may start agents. Agents you open yourself work anywhere.'),
  s.data.projects.map(p => row(p.name, short(p.path), () => go('project', { project: p.id }), { key: `p${p.id}` })),
  addBox())

const FIELDS = [
  ['setup', 'Setup', 'Runs once in each new copy, before the agent starts.', 'npm install'],
  ['dev', 'Run', 'Starts the app, so you can look at what an agent made.', 'npm run dev'],
  ['gate', 'Check', 'Has to pass before yap merges work by itself. Changing it asks you on your screen.', 'npm test'],
]
function projectPage() {
  const p = s.data.projects.find(p => p.id === Number(s.project))
  if (!p) return page('Project', h('p', { class: 'hint', key: 'gone' }, 'It is no longer in yap.'))
  const mine = (s.edits[p.id] ??= {})
  const changed = FIELDS.filter(([k]) => mine[k] !== undefined && mine[k].trim() !== (p[k] ?? ''))
  const save = () => changed.length && act('save', async () => {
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
  return page(p.name,
    h('p', { class: 'hint', key: 'path', title: p.path }, short(p.path)),
    FIELDS.map(([k, label, hint, example]) => h('div', { class: 'field', key: k }, h('label', { for: `f-${k}` }, label), h('input', { id: `f-${k}`, class: 'mono', type: 'text', spellcheck: 'false', value: mine[k] ?? p[k] ?? '', placeholder: (k === 'gate' && p.hint) || example, oninput: e => ((mine[k] = e.target.value), draw()), onkeydown: e => e.key === 'Enter' && save() }), h('div', { class: 'hint' }, hint))),
    (removing || s.box) && strip('Answer on your screen.', `${removing && working ? `${many(working, 'agent')} working here will be stopped. ` : ''}No answer in two minutes is a no.`),
    h('div', { class: 'acts', key: 'acts' }, button(s.busy.has('save') && !s.box ? 'Saving' : 'Save', save, { cls: 'main', off: !changed.length, name: 'save' }),
      button('Folder', () => act('folder', () => call('POST', `projects/${p.id}/folder`)), { name: 'folder' }),
      button('Remove', () => act('forget', async () => {
        const { stopped = 0 } = await call('POST', 'projects/forget', { name: p.name })
        go('projects')
        await refresh()
        say(`${p.name} is removed${stopped ? `, and ${many(stopped, 'agent')} ${stopped === 1 ? 'was' : 'were'} stopped` : ''}. Its folder stays as it is.`)
      }), { cls: 'risk end', name: 'forget' })))
}

// ---- Settings

function settingsPage() {
  const { projects, relays, settings, login, tray, version, name, system, agents } = s.data
  const set = (k, v) => act(`set${k}`, () => call('PATCH', 'settings', { [k]: v }).then(refresh))
  // Shown at once, so the arrows can run through it.
  const notify = v => {
    settings.notify = v
    draw()
    call('PATCH', 'settings', { notify: v }).catch(e => say(e.message, true)).then(refresh)
  }
  const windows = system === 'win32'
  const icon = tray ? null : windows ? "Needs yap's icon by the clock." : 'On Windows for now.'
  const opt = (label, hint, control, cls = '') => h('div', { class: `item ${cls}`, key: label }, h('div', null, h('div', { class: 'label' }, label), h('div', { class: 'hint' }, hint)), control)
  const toggle = (k, on, label, off) => h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': label, disabled: off, onclick: () => set(k, !on) })
  const working = agents.filter(a => a.state === 'working' && a.kind !== 'session').length
  return page('Settings',
    part('Friends', friendRows(), h('div', { class: 'acts', key: 'acts' }, button('Connect a friend', () => meet(), { icon: 'add' }))),
    part('Apps',
      !relays.length && h('p', { class: 'hint', key: 'none' }, 'None yet. Connect an app, and you can reach the agents here from a browser anywhere.'),
      relays.map(r => row(r.name, state(r), () => go('relay', { relay: r.relay }), { dot: r.connected, key: r.relay })),
      h('div', { class: 'acts', key: 'acts' }, button('Connect an app', () => go('connect'), { cls: relays.length ? '' : 'main', icon: 'add' }))),
    part('Projects', row(projects.length ? many(projects.length, 'folder') : 'None yet', projects.length ? listed(projects.map(p => p.name)) : 'Where an app may start agents', () => go('projects'), { key: 'projects' })),
    part('Look', choice('Look', [['system', 'Auto'], ['dark', 'Black'], ['light', 'White']], document.documentElement.dataset.look, v => {
      localStorage.setItem('yap-look', (document.documentElement.dataset.look = v))
      draw()
    })),
    part('This computer',
      opt('Start when I log in', windows ? 'So your apps can reach it.' : 'On Windows for now.', toggle('login', login, 'Start when I log in', !windows)),
      opt('Tell me', icon ?? 'With a notification from the icon by the clock.', choice('Tell me', [['asks', 'Questions'], ['all', 'Everything'], ['off', 'Nothing']], settings.notify, notify, !tray), 'wrap'),
      opt('Stay awake', icon ?? 'While an agent works.', toggle('awake', settings.awake, 'Stay awake', !tray)),
      opt('Wake idle agents', 'So one reads another agent’s message without you. Your own always wake it.', toggle('wake', settings.wake, 'Wake idle agents')),
      opt('Background agents', 'The most at once.', h('div', { class: 'step' },
        button('', () => set('spawns', settings.spawns - 1), { icon: 'less', label: 'One less', off: settings.spawns <= 0, name: 'setspawns' }), h('output', null, String(settings.spawns)), button('', () => set('spawns', settings.spawns + 1), { icon: 'add', label: 'One more', off: settings.spawns >= 50, name: 'setspawns' }))),
      opt(`yap ${version}`, `On ${name}.${working ? ` Quitting stops ${many(working, 'agent')}.` : ''}`, twice('quit', 'Quit', 'Quit it?', () => act('quit', async () => {
        await call('POST', 'app/quit')
        s.quit = true
      })))))
}

// ---- The whole window

const PAGES = { home, said, settings: settingsPage, relay: relayPage, connect: connectPage, code: codePage, projects: projectsPage, project: projectPage, friend: friendPage, meet: meetPage, waiting: waitingPage }
const whole = (key, title, ...text) => h('div', { class: 'quiet', key, role: 'status' }, h('h1', { tabindex: -1 }, title), h('p', null, text))

function view() {
  const plain = kid => [h('header', { class: 'top', key: 'top' }, mark()), kid]
  if (s.line === 'out') return plain(whole('out', 'Open yap again.', 'This window is no longer signed in. Close it, then click the icon by the clock, or type ', h('kbd', null, 'yap app'), ' in a terminal.'))
  if (s.line === 'off')
    return plain(whole('off', s.quit ? 'yap has quit.' : 'yap has stopped.', s.quit ? 'You can close this window. To start it again, type ' : s.data?.tray ? 'The icon by the clock brings it back, and this window carries on. If it stays away, type ' : 'This window carries on when yap is back. To start it, type ', h('kbd', null, s.data && s.data.system !== 'win32' ? 'yap start' : 'yap tray'), ' in a terminal.'))
  return s.data ? PAGES[s.at]() : plain(null)
}

let last = ''
function draw() {
  const had = document.activeElement
  patch(root, [h('main', { class: 'panel', key: 'panel' }, view()),
    s.toast && h('div', { class: `toast ${s.toast.bad ? 'bad' : ''}`, role: 'status', key: `t${s.toast.text}` }, h('span', null, s.toast.text), h('button', { type: 'button', 'aria-label': 'Close', onclick: () => ((s.toast = null), draw()) }, glyph('close')))].filter(Boolean))
  const n = s.line === 'on' ? questions().length : 0
  const asks = n > 0 && s.at === 'home'
  document.body.classList.toggle('asked', asks)
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).backgroundColor
  document.title = n ? `(${n}) yap` : 'yap'
  // A new place, or what had the keyboard is gone: the next best thing gets it.
  const place = `${s.line} ${s.at} ${s.at === 'home' ? s.q : ''} ${!!s.offer?.code} ${!!s.invite?.text}`
  if (place !== last || !had?.isConnected) root.querySelector(asks ? '.ask textarea' : '.back, .quiet h1')?.focus({ preventScroll: true })
  last = place
}

// ---- Start

{
  const asked = new URLSearchParams(location.hash.slice(1))
  const wanted = asked.get('open')
  if (asked.get('ticket')) {
    // Out of the address before anything else: it is nobody's to copy.
    history.replaceState(null, '', location.pathname + location.search)
    await enter(asked.get('ticket'))
  }
  const [at, what] = location.hash.slice(1).split('/')
  if (PAGES[at] && at !== 'code') Object.assign(s, { at, ...(what ? { [at]: decodeURIComponent(what) } : {}) })
  draw()
  refresh().then(() => {
    if (wanted === 'settings') return go('settings')
    // From a notification: that agent's question, or, when it asks nothing, what was said.
    const a = wanted && s.data?.agents.find(a => a.id === wanted || a.id.startsWith(wanted))
    if (!wanted) return
    if (a?.asks[0]) s.q = a.asks[0].id
    go(a?.asks[0] || !a ? 'home' : 'said')
  })
}
listen()
setInterval(draw, 30_000)
// The title bar takes its colour from the page.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw)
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
  if (s.toast) (s.toast = null), draw()
  else if (s.adding) (s.adding = null), draw()
  else if (s.at !== 'home') up()
})
// One window: a new one, from the icon or a notification, takes over from the one before it.
if (!demo && matchMedia('(display-mode: standalone), (display-mode: minimal-ui)').matches) {
  const others = new BroadcastChannel('yap')
  others.onmessage = () => close()
  others.postMessage('here')
  // Opened, it is small and by the clock. The browser brings back the size the window last had, now or a moment later,
  // so a big one is made small until it stays so. Once it is open its size is the person's.
  const [w, tall] = [Math.min(416, screen.availWidth), Math.min(680, screen.availHeight)]
  const fit = () => {
    if (outerWidth <= w + 40 && outerHeight <= tall + 40) return
    resizeTo(w, tall)
    moveTo(screen.availLeft + screen.availWidth - w - 12, screen.availTop + screen.availHeight - tall - 12)
  }
  if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') for (const ms of [0, 100, 300, 700]) setTimeout(fit, ms)
}
