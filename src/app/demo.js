// The window without a yap behind it: /app?demo=<scene>, for pictures and for trying a change. Scenes: ask, many, quiet,
// long, first (nothing yet), idle, wants (two that ask in their own terminals), down (relays out of reach), late (a code about to run out), refuses (a relay that is
// none), friends (two of them), slow (the question on the screen is open), again (yap starts again), loading, stopped, out. The address picks
// the place, as in #settings, #said, #connect, #relay/<address>, #projects, #project/1. In the box for a project's path,
// "gone", "file" and "plain" in it are no folder, a file and a folder without history. Everybody here is made up.
const now = Date.parse('2026-12-28T14:32:00')
const m = n => now - n * 60_000
let id = 0
const agent = (name, project, state = 'working', asks = [], at = 5) => ({ id: `a${++id}`, kind: 'session', name, project, state: asks.length ? 'waiting' : state, doing: '', task: null, at: m(at), asks: asks.map(text => ({ id: `q${++id}`, text })) })

const working = () => [agent('board', 'shop'), agent('mail', 'shop'), agent('limits', 'relay'), agent('client', 'relay'), agent('paint', 'website'), agent('type', 'website')]
const AUTH = 'Old sign-ins are still in the first table. Drop them, or keep them for a month?'
const LONG = 'packages/enterprise-customer-portal/src/components/onboarding/steps/organisation/BillingAddressAutocompleteCombobox.tsx has two owners in `CODEOWNERS`, and they disagree in the last three pull requests about whether the address may be looked up before the person has agreed.\n\n- **Look it up at once**, as it is now: faster, and one owner calls it a leak.\n- **Ask first**: one more click for everybody, and the other owner calls it a step back.\n\nWhich of the two should I build? I can also put it behind a flag:\n\n```\nflags.lookupBeforeConsent = false\n```'
const SCENES = {
  quiet: working, down: working, late: working, refuses: working, slow: working, again: working,
  friends: working,
  // Two that ended their turn on a question, in their own terminals.
  wants: () => [{ ...agent('checkout', 'shop', 'idle'), wants: 'What should someone see when checkout is rejected?\n\n1. A message on the same page\n2. The cart, with the item marked\n\nReply 1 or 2.' }, { ...agent('type', 'website', 'idle', [], 9), wants: 'Both headings fit now. Should I push it?' }, agent('limits', 'relay')],
  idle: () => [agent('board', 'shop', 'idle')],
  first: () => [],
  ask: () => [agent('auth', 'shop', '', [AUTH]), ...working()],
  many: () => [agent('auth', 'shop', '', [AUTH], 9), agent('limits', 'relay', '', ['May I turn the relay off for a minute to try the new limit?'], 4), agent('type', 'website', '', ['Two headings do not fit on a phone. Shorten the words, or make them smaller?'], 1), ...working()],
  long: () => [agent('Outcome-first-rewrite-of-the-onboarding-and-every-email-it-sends in all eleven languages, with tests', 'enterprise-customer-portal-frontend-monorepo', '', [LONG])],
}
const FRIENDS = [
  { id: 'f1', name: 'Mika', slug: 'mika', at: m(3000), on: true, ended: false, waiting: 0, projects: [{ key: 'k1', id: 1, name: 'shop', mine: true, theirs: true, together: true, open: false }, { key: 'k9', id: null, name: 'shop-mobile', mine: false, theirs: true }], sessions: [{ project: 'shop', name: 'cart', doing: 'moving the cart to the new cookie', busy: true }, { project: 'shop', name: 'checkout', doing: '', busy: false }] },
  { id: 'f2', name: 'Noor', slug: 'noor', at: m(9000), on: false, ended: false, waiting: 1, projects: [{ key: 'k3', id: 3, name: 'website', mine: true, theirs: false }], sessions: [] },
]
const WAITING = [
  { id: 'w1', repo: 'C:/Users/sam/code/shop', kind: 'say', from: 'session @auth', to: 'next', at: m(42), text: 'The cookie is renamed and both names are read. What is left:\n\n- take the old name out once the cart is merged\n- `npm test` has one slow case in `session.test.ts`, which is not ours\n- the docs still show the old name' },
  { id: 'w2', repo: 'C:/Users/sam/code/website', kind: 'question', from: 'session @paint', to: 'Noor', at: m(18), text: 'Which of the two greens is the one in the logo?' },
  { id: 'w3', repo: 'C:/Users/sam/code/shop', kind: 'say', from: 'session @mika/cart', to: 'next', at: m(190), read: { by: 'auth', at: m(150) }, text: 'The cart reads the session once a page now.' },
]
const SAID = [
  [1, 'website', 'paint', ['type'], 'say', 'Go ahead, I am done in that file.'],
  [3, 'website', 'type', ['paint'], 'question', 'I need two lines in `index.html`. Is that all right?'],
  [12, 'shop', '4b431a2d', ['auth'], 'end', 'The weekly digest has one subject line and no emoji.\n\n- The old template is still there, and a test compares the two.\n- `npm test` passed: 412 of 412.\n\nLeft for you: the preview text still says “Your week in review”, which I did not touch because nobody asked.'],
  [28, 'shop', 'auth', ['4b431a2d'], 'start', 'Make the weekly digest quieter: one subject, no emoji. Keep the old template until it is tested.'],
  [31, 'shop', 'auth', ['board'], 'say', 'Same name, same shape. Only where it is stored changes.'],
  [36, 'shop', 'board', ['auth'], 'question', 'Does your change touch the session cookie? The board reads it.'],
  [64, 'relay', 'you', ['limits', 'client', 'notes'], 'say', 'Nobody deploys today.'],
].map(([at, project, from, to, kind, text]) => ({ at: m(at), project, from, to, kind, text }))

const project = (n, name, path, more = {}) => ({ id: n, name, path, base: 'main', tracker: `acme/${name}`, setup: '', dev: '', gate: '', hint: '', ...more })
const PROJECTS = [
  project(1, 'shop', 'C:/Users/sam/code/shop', { setup: 'npm ci', dev: 'npm run dev', gate: 'npm test' }),
  project(2, 'relay', 'C:/Users/sam/code/relay', { setup: 'bun install', hint: 'bun run check' }),
  project(3, 'website', 'C:/Users/sam/code/website', { dev: 'npm run dev' }),
  project(4, 'notes', 'C:/Users/sam/code/notes', { tracker: null }),
]
const BROWSERS = [
  { id: 'b1', name: 'Chrome on Windows', at: m(60 * 24 * 12), seen: m(0), on: true },
  { id: 'b2', name: 'Safari on iPhone', at: m(60 * 24 * 5), seen: m(47), on: false },
]
const wait = ms => new Promise(done => setTimeout(done, ms))
const no = (code, error = code, status = 400) => {
  throw Object.assign(new Error(error), { code, status })
}
const RINAI = 'https://yap.rinai.dev'
const called = url => (url === RINAI ? 'Rinai' : new URL(url).host)

export function play(scene) {
  if (!SCENES[scene] && !['loading', 'stopped', 'out'].includes(scene)) scene = 'ask'
  const some = !['first', 'refuses', 'slow'].includes(scene)
  const up = scene !== 'down'
  const data = {
    version: '0.2.0', startedAt: m(312), pid: 1, name: 'sam-pc', system: 'win32', login: some, tray: true,
    me: 'Sam', friends: scene === 'friends' ? structuredClone(FRIENDS) : [],
    relays: !some ? [] : [
      { relay: RINAI, name: 'Rinai', page: 'https://rinai.dev/agents', connected: up, browsers: BROWSERS.map(b => ({ ...b, on: b.on && up })) },
      { relay: scene === 'long' ? 'https://a-relay-with-quite-a-long-name.infrastructure.example.com' : 'https://relay.example.com', name: scene === 'long' ? 'a-relay-with-quite-a-long-name.infrastructure.example.com' : 'relay.example.com', page: null, connected: true, browsers: [] },
    ],
    agents: (SCENES[scene] ?? working)(), projects: scene === 'first' ? [] : PROJECTS, settings: { spawns: 3, notify: 'asks', awake: true, wake: true },
    waiting: scene === 'friends' ? structuredClone(WAITING) : [],
  }
  let changed = () => {}
  return {
    now,
    listen(refresh, tell) {
      changed = refresh
      if (['stopped', 'out'].includes(scene)) setTimeout(() => tell(scene === 'out' ? 'out' : 'off'), 150)
      if (scene === 'again') setTimeout(() => ((data.startedAt = now), refresh()), 1500)
    },
    async call(method, path, body) {
      if (scene === 'loading') return new Promise(() => {})
      if (scene === 'out') throw new Error('out')
      if (path === 'app') return structuredClone(data)
      if (path === 'friends/invite') return method === 'DELETE' ? {} : (await wait(300), { invite: `yap-friend.${'WyJodHRwczovL3lhcC5yaW5haS5kZXYiLCI0ZjFjOWE3MGJlMmQ4ODM2LjVhZDAxYzdlLlprM3ZRMHg4eVdKbTVUMXJCbjZzTGhDMmRQZ0V1QTlmVnRYb0tpN1JxTXciLCJTYW0iLCJzaG9wIl0'}`, until: now + 583_000 })
      if (path === 'friends/join') return await wait(300), data.friends.push(structuredClone(FRIENDS[0])), { id: 'f1', name: 'Mika', project: 'shop', here: true }
      if (path.endsWith('/share')) for (const f of data.friends) for (const p of f.projects) if (p.id === body.project) p.mine = body.on
      if (path.startsWith('friends/') && method === 'DELETE') data.friends = data.friends.filter(f => f.id !== path.split('/')[1])
      if (path.startsWith('waiting/')) return (data.waiting = data.waiting.filter(w => w.id !== path.split('/')[1])), {}
      if (path.endsWith('/together')) for (const f of data.friends) for (const p of f.projects) if (p.id === body.project) p.together = body.on
      if (path === 'said') return scene === 'first' ? [] : scene === 'friends' ? structuredClone([{ at: m(2), project: 'shop', from: 'mika/cart', to: ['auth'], kind: 'say', text: 'Yes, in `cart.ts`. I will read both names until yours is merged.' }, { at: m(3), project: 'shop', from: 'auth', to: ['mika/cart'], kind: 'question', text: 'Does the cart read the session cookie? I am renaming it.' }, ...SAID]) : structuredClone(SAID)
      if (path === 'browsers/offer' && method === 'POST') {
        await wait(scene === 'slow' ? 60_000 : 300)
        if (scene === 'refuses') throw new Error(`${body.relay} is not a relay this yap can use. If it should be one, it may need an update.`)
        if (!data.relays.some(r => r.relay === body.relay)) data.relays.push({ relay: body.relay, name: called(body.relay), page: body.page ?? null, connected: true, browsers: [] })
        const r = data.relays.find(r => r.relay === body.relay)
        return { relay: r.relay, name: r.name, link: r.page && `${r.page}#pair=x`, code: '4f1c9a70be2d8836.5ad01c7e.Zk3vQ0x8yWJm5T1rBn6sLhC2dPgEuA9fVtXoKi7RqMw', until: now + (scene === 'late' ? 41_000 : 583_000) }
      }
      if (path === 'browsers/open') return setTimeout(() => (data.relays.find(r => r.page).browsers.push({ id: `b${++id}`, name: 'Firefox on Linux', at: now, seen: now, on: true }), changed()), 800), {}
      if (path === 'bridge') return (data.relays = data.relays.filter(r => r.relay !== body.relay)), { told: true }
      if (method === 'DELETE' && path !== 'browsers/offer') for (const r of data.relays) r.browsers = r.browsers.filter(b => b.id !== path.split('/')[1])
      if (path.endsWith('/say')) data.agents = data.agents.map(a => (a.asks.some(q => q.id === body.re) ? { ...a, asks: a.asks.filter(q => q.id !== body.re), state: 'working' } : a))
      if (path === 'settings') for (const [k, v] of Object.entries(body)) k === 'login' ? (data.login = v) : (data.settings[k] = v)
      if (path === 'projects') {
        await wait(200)
        if (/gone/.test(body.path)) no('no_folder')
        if (/file/.test(body.path)) no('not_folder')
        if (/plain/.test(body.path) && !body.init) no('no_history')
        const p = project(data.projects.length + 1, body.path.split(/[\\/]/).filter(Boolean).at(-1), body.path)
        data.projects = [...data.projects, p]
        return p
      }
      if (path === 'projects/forget') return await wait(900), (data.projects = data.projects.filter(p => p.name !== body.name)), { stopped: 0 }
      if (path.startsWith('projects/') && body?.gate !== undefined) await wait(1500), no('declined')
      return {}
    },
  }
}
