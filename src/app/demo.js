// The window without a yap behind it: /app?demo=<scene>, for pictures and for trying a change. Scenes: day, first,
// ready, loading, stopped, out, line, failed, forty, long, offer, late. Nothing here runs unless the address asks.
const now = Date.parse('2026-12-28T14:32:00')
const m = n => now - n * 60_000
let id = 0
const agent = (state, name, project, doing, at, more = {}) => ({ id: `a${++id}`, kind: 'chat', name, project, state, doing, task: null, at: m(at), asks: [], ...more })
let asks = 0
const q = text => ({ id: `q${++asks}`, text })

const day = () => [
  agent('waiting', 'Move sign-in to the new store', 'shop', '', 6, { kind: 'spawn', asks: [q('Old sign-ins are still in the first table. Drop them when the new one is in, or keep them for a month?')] }),
  agent('failed', 'Tighten the relay’s rate limit', 'relay', 'bun run check ended with 1: relay.check.ts, a second line is refused', 22, { task: 214 }),
  agent('working', 'Drag a card between columns on touch', 'shop', 'Edit client/board-order.ts', 11, { task: 231 }),
  agent('working', 'Why is the first paint slow on the landing?', 'website', 'Reading the waterfall: the film’s poster loads before the type', 3),
  agent('working', 'design-system', 'website', 'Changed src/demo.css', 48, { kind: 'session' }),
  agent('idle', 'Session 4b431a2d', 'notes', '', 35, { kind: 'session' }),
  agent('idle', 'Give the weekly digest a quieter subject line', 'shop', 'I changed the subject and left the preview text. Want that shorter too?', 54, { task: 219 }),
  agent('done', 'Retry a lost connection without losing the draft', 'shop', 'The draft survives now, and a test covers it.', 130, { task: 208 }),
]
const FAILS = ['npm test ended with 1: 3 of 412 failed', 'The turn ended with an error', 'Could not make its copy: the disk is full']
const forty = () => {
  const names = ['Fix the flicker on the board', 'Sort milestones by date', 'Write the release notes', 'Update the Go modules', 'Find the leak in the poller', 'Rename the store’s tables', 'Trim the bundle', 'Answer the review on #188']
  const projects = ['shop', 'relay', 'website', 'notes', 'terminal', 'show-radar']
  const doing = ['Edit src/server.ts', 'Bash bun run check', 'Read docs/yap.md', 'Reading the test that fails', 'Grep onclose', 'Edit client/app.tsx']
  const list = (state, n, from) => Array.from({ length: n }, (_, i) => agent(state, names[(i * 3 + from) % 8], projects[(i + from) % 6], state === 'failed' ? FAILS[i % 3] : state === 'done' ? 'It is in, and a test covers it.' : doing[(i * 5 + from) % 6], i * 4 + from, i % 3 === 1 ? { kind: 'spawn' } : {}))
  return [
    agent('waiting', 'Publish the package', 'terminal', '', 31, { asks: [q('The name “termkit” is free on npm, “termkit-core” is not. Publish under the first?')], kind: 'spawn' }),
    agent('waiting', 'compare-load', 'show-radar', '', 9, { asks: [q('Which build should I measure against?'), q('May I use the 5070 while the game is open?')], kind: 'session' }),
    ...list('failed', 3, 2), ...list('working', 21, 1), ...list('idle', 6, 5), ...list('done', 8, 40),
  ]
}
const LONG = 'Outcome-first-rewrite-of-the-onboarding-and-every-email-it-sends-including-the-ones-nobody-reads-any-more in all eleven languages, with tests'
const long = () => [
  agent('waiting', LONG, 'enterprise-customer-portal-frontend-monorepo', '', 2, { kind: 'spawn', asks: [q('packages/enterprise-customer-portal/src/components/onboarding/steps/organisation/BillingAddressAutocompleteCombobox.tsx has two owners in CODEOWNERS and they disagree in the last three pull requests about whether the address is asked before or after the plan.\n\nI can follow the older decision (before), the newer one (after), or keep both behind the flag that is already there. The flag costs one more state to test. Which one?')] }),
  agent('failed', LONG, 'enterprise-customer-portal-frontend-monorepo', 'error: Cannot find module "@enterprise/customer-portal-design-tokens/dist/esm/typography/scale.generated.js"', 60 * 23),
  agent('working', LONG, 'enterprise-customer-portal-frontend-monorepo', 'Edit packages/enterprise-customer-portal/src/components/onboarding/steps/organisation/Billing.tsx', 60 * 5),
  agent('working', 'ok', 'x', 'Read a', 0),
]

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
  { id: 'b3', name: 'Firefox on Linux', at: m(60 * 24 * 30), seen: m(60 * 24 * 9), on: false },
]
const EVENTS = [
  ['you', 'On a phone a card can’t be dragged: the page scrolls instead. Make a long press pick it up, and keep the scroll for a quick swipe.'],
  ['tool', 'Bash gh rinai brief 231'], ['tool', 'Bash gh rinai claim 231'], ['tool', 'Read client/board-order.ts'], ['tool', 'Grep touchstart'], ['tool', 'Read client/views/board.tsx'], ['tool', 'Read client/styles/board.css'], ['tool', 'Read test/board.test.ts'], ['tool', 'Bash npm test -- board'],
  ['text', 'The board listens for `pointerdown` and lets the browser decide, so a finger always scrolls. I’ll hold for 220 ms before a card lifts:\n\n- **A quick swipe** scrolls, as now.\n- **A long press** lifts the card and locks the scroll until you let go.\n\n```\nconst HOLD = 220\nlet timer = setTimeout(() => lift(card, e.pointerId), HOLD)\n```'],
  ['tool', 'Edit client/board-order.ts'], ['tool', 'Edit client/styles/board.css'], ['tool', 'Bash npm test -- board'],
  ['text', 'The tests pass. One thing is left: the lifted card sits under the finger, so I’m moving it up a little.'],
  ['tool', 'Edit client/board-order.ts'],
]
const FAILED = [
  ['you', 'The relay lets one browser open as many lines as it likes. Four is enough.'],
  ['tool', 'Read relay/worker.ts'], ['tool', 'Edit relay/worker.ts'], ['tool', 'Bash cd relay && bun run check'],
  ['text', 'I capped the lines at four per browser. The check still opens a fifth on purpose, so I’m reading what it wants.'],
  ['error', 'bun run check ended with 1: relay.check.ts, a second line is refused'],
]

export function play(scene) {
  scene ||= 'day'
  const some = !['first', 'ready'].includes(scene)
  const data = {
    version: '0.2.0', startedAt: m(312), pid: 1, name: scene === 'long' ? 'DESKTOP-STUDIO-WORKSTATION-UPSTAIRS-02' : 'sam-pc', system: 'win32', login: some, tray: true,
    line: { relay: scene === 'first' ? null : 'https://yap.rinai.dev', connected: scene !== 'line' && scene !== 'first' },
    browsers: scene === 'first' ? [] : scene === 'long' ? [{ ...BROWSERS[0], name: 'Chrome 143 on Windows 11, the one on the big screen in the studio upstairs' }] : BROWSERS,
    agents: scene === 'forty' ? forty() : scene === 'long' ? long() : some ? day() : [],
    projects: scene === 'first' ? [] : scene === 'long' ? [project(1, 'enterprise-customer-portal-frontend-monorepo', 'C:/Users/someone-with-a-long-name/Documents/Repositories/customers/enterprise/enterprise-customer-portal-frontend-monorepo', { setup: 'corepack enable && pnpm install --frozen-lockfile && pnpm --filter ./packages/design-tokens run build' })] : PROJECTS,
    settings: { spawns: 3, notify: 'all', awake: true },
  }
  const events = f => f.map(([kind, text], i) => ({ n: i + 1, at: m(20 - i), kind, text }))
  const one = a => ({
    branch: a.kind === 'chat' ? `yap/${a.task ?? 'chat'}-${a.id}` : null, pr: a.state === 'done' ? { number: 341, url: 'https://github.com/acme/shop/pull/341' } : null, model: '', queued: null,
    run: a.task === 231 ? { state: 'running', url: 'http://localhost:5174/' } : null, files: a.kind === 'session' ? ['src/demo.css', 'src/plane.js', 'src/index.astro', 'public/archivo.woff2'] : [],
    can: { say: true, stop: a.state === 'working' || a.state === 'waiting', folder: true }, events: events(a.state === 'failed' ? FAILED : EVENTS), ...a,
  })
  return {
    now,
    listen: (_, tell) => ['stopped', 'out'].includes(scene) && setTimeout(() => tell(scene === 'out' ? 'out' : 'off'), 150),
    async call(method, path, body) {
      if (scene === 'loading') return new Promise(() => {})
      if (scene === 'out') throw new Error('out')
      if (path === 'app') return structuredClone(data)
      if (path === 'browsers/offer') return { link: 'https://rinai.dev/#pair=x', code: 'k7f2m9qa.4821-6630.Zk3vQ0x8yWJm5T1rBn6sLhC2dPgEuA9fVtXoKi7RqMw', until: now + (scene === 'late' ? 41_000 : 583_000) }
      if (path.startsWith('agents/') && method === 'GET') return one(data.agents.find(a => a.id === path.split(/[/?]/)[2]) ?? data.agents[0])
      if (path.endsWith('/say') && body.re) data.agents = data.agents.map(a => (a.asks.some(x => x.id === body.re) ? { ...a, asks: a.asks.filter(x => x.id !== body.re), state: a.asks.length > 1 ? 'waiting' : 'working', doing: 'Read your answer', at: now } : a))
      if (path === 'settings') for (const [k, v] of Object.entries(body)) k === 'login' ? (data.login = v) : (data.settings[k] = v)
      if (method === 'DELETE') data.browsers = data.browsers.filter(b => b.id !== path.split('/')[1])
      return {}
    },
  }
}
