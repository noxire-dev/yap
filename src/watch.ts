import type { Project, Tracker } from './ports'
import { type Sessions, norm } from './sessions'

const EVERY = 60_000
/** A board that can't be read is left alone this long. */
const REST = 10 * 60_000
const LONG = 4000
const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' }

/**
 * What people write on the page of a task, told to the agent that works on it: a session whose `doing` starts with
 * `#12`, which `gh rinai claim 12` sets. Only from people who may write to the repo: on a public one anybody can
 * comment, and an agent reads every word. This person's own login is left out, their agents write under it too.
 */
export class BoardWatch {
  /** Project and task to the time of the last comment seen, from when somebody took it up. */
  private seen = new Map<string, number>()
  private rest = new Map<string, number>()

  constructor(
    private o: {
      sessions: Pick<Sessions, 'tasks' | 'commented'>
      projects: () => Project[]
      tracker: Pick<Tracker, 'comments' | 'me'>
      now?: () => number
    },
  ) {}

  private now = () => (this.o.now ?? Date.now)()

  start() {
    const next = () => setTimeout(() => void this.look().finally(next), EVERY)
    next()
  }

  async look() {
    const on = new Set<string>()
    for (const { repo, n } of this.o.sessions.tasks()) {
      const p = this.o.projects().find(p => norm(p.path) === repo)
      if (!p?.tracker) continue
      const key = `${p.tracker}#${n}`
      on.add(key)
      const since = this.seen.get(key)
      // It reads the task as it takes it up: what comes after is news.
      if (since === undefined) {
        this.seen.set(key, this.now())
        continue
      }
      if ((this.rest.get(p.tracker) ?? 0) > this.now()) continue
      try {
        const me = await this.o.tracker.me()
        const fresh = (await this.o.tracker.comments(p.tracker, n, since)).filter(c => c.at > since)
        for (const c of fresh) {
          this.seen.set(key, Math.max(c.at, this.seen.get(key)!))
          if (!c.writes || !c.text || c.by === me) continue
          const by = c.by.replace(/[^\w-]/g, '').slice(0, 40)
          const text = c.text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, '')
          await this.o.sessions.commented({ project: p.path, n, who: c.agent ? `${NAMES[c.agent] ?? c.agent.replace(/[^\w.-]/g, '')} for ${by}` : by, text: text.length > LONG ? `${text.slice(0, LONG)}… [cut: the task's page has all of it]` : text })
        }
      } catch {
        this.rest.set(p.tracker, this.now() + REST)
      }
    }
    for (const key of this.seen.keys()) if (!on.has(key)) this.seen.delete(key)
  }
}
