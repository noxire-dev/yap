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
    // `since`: from when it was taken up, or the last comment told: the session keeps it, so a restart misses none.
    for (const { repo, n, since } of this.o.sessions.tasks()) {
      const p = this.o.projects().find(p => norm(p.path) === repo)
      if (!p?.tracker) continue
      if ((this.rest.get(p.tracker) ?? 0) > this.now()) continue
      try {
        const me = await this.o.tracker.me()
        const fresh = (await this.o.tracker.comments(p.tracker, n, since)).filter(c => c.at > since)
        for (const c of fresh) {
          if (!c.writes || !c.text || c.by === me) continue
          const by = c.by.replace(/[^\w-]/g, '').slice(0, 40)
          const text = c.text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, '')
          await this.o.sessions.commented({ project: p.path, n, at: c.at, who: c.agent ? `${NAMES[c.agent] ?? c.agent.replace(/[^\w.-]/g, '')} for ${by}` : by, text: text.length > LONG ? `${text.slice(0, LONG)}… [cut: the task's page has all of it]` : text })
        }
      } catch {
        this.rest.set(p.tracker, this.now() + REST)
      }
    }
  }
}
