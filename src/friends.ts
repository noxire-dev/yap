import { createHash } from 'node:crypto'
import { Yap, type Saved, type Status } from '../sdk/remote'
import { OFFER, Relays } from './bridge'
import type { Project } from './ports'
import { type Away, type AwaySession, NEXT, type Sessions, type Waits, norm } from './sessions'

/**
 * Friends: other people whose yap this one talks to, so agents on two computers can message each other in the
 * projects both chose. One invites and the other joins, over a relay and a line like a browser's (docs/yap.md, "The
 * line"): the relay reads none of it. It has a pairing of its own, and what a friend may say is the four verbs here and
 * nothing of `remote()`: no starting agents, no reading files, no project that isn't shared.
 */

/** One friend, as it is kept in ~/.yap/friends.json. */
interface Kept {
  /** The one who joined: the relay's id for it. The one who invited: `<device>.<id>`, as both must differ here. */
  id: string
  /** What they call themselves. */
  name: string
  /** How agents here address them: `@<slug>/<session>`. */
  slug: string
  at: number
  /** The projects of ours they get, by `key`. */
  shares: string[]
  /** Of those, the ones the person said their agents may ask for work in without asking each time. */
  together?: string[]
  /** What our agents wrote to theirs that has not arrived, oldest first: it goes when their computer is on. */
  out?: Out[]
  /** The last of theirs that came, with what we answered: one sent again, because the answer was lost, is not told twice. */
  got?: [string, unknown][]
  /** They ended it, and the person was told. */
  over?: true
  /** Set when we joined them: our way in. Without it they joined us. */
  saved?: Saved
}
/** `project`: its key. */
interface Out {
  id: string
  project: string
  to?: string
  every?: boolean
  next?: boolean
  from: string
  back: string
  kind: string
  text: string
  re?: string
  at: number
}
interface File {
  me?: string
  friends: Kept[]
}

/** What one side tells the other: the projects it shares, and the sessions of those that both do. */
interface State {
  name: string
  projects: { key: string; name: string; together: boolean; sessions: AwaySession[] }[]
}
interface Live {
  state: State | null
  line?: Yap
  status?: Status
  /** What we last told them, so the same thing is not said twice. */
  told: string
  /** When their latest messages came. */
  heard: number[]
  /** What waits for them is on its way; or tried, and not again before then. */
  sending?: boolean
  /** Messages of theirs being told now, by id. */
  taking?: Map<string, Promise<unknown>>
  again?: number
}

/** A friend as the window and the command line show it. */
export interface FriendView {
  id: string
  name: string
  slug: string
  at: number
  /** Their yap is on the line now. */
  on: boolean
  /** They ended it: nothing comes through any more. */
  ended: boolean
  /** `id`: the project here, when there is a copy. `mine`, `theirs`: who shares it. Agents talk where both do. */
  projects: { key: string; id: number | null; name: string; mine: boolean; theirs: boolean; together: boolean; open: boolean }[]
  /** Messages that wait here until their computer is on. */
  waiting: number
  sessions: { project: string; name: string; doing: string; busy: boolean }[]
}

/** Messages one friend's agents may send in this long. Two agents that keep each other going stop here. */
const RATE = 30
const WINDOW = 10 * 60_000
const LONG = 16_000
/** Messages kept for a friend whose computer is off. */
const KEEP = 50
/** How long until what did not go is tried again. */
const AGAIN = 30_000
/** How long the one who joined may take to answer. */
const PATIENCE = 15_000
const LOOK = 5_000

/** What another try may mend: they are away, the line broke, or they have had as many as they take for now. */
const passing = (e: any) => [429, 500, 502, 503, 504].includes(e?.status)
/** Why it did not go, in our words: theirs would be read as yap's own. */
const refusal = (e: any, name: string) =>
  ({
    403: `${name} does not share that project`, 404: `there is no such session at ${name}'s`, 409: `more than one session of ${name}'s goes by that name`,
    413: 'it is too long', 507: `too many messages wait unread for ${name}'s agents already`,
  } as Record<number, string>)[e?.status] ?? `${name}'s yap did not take it${Number.isInteger(e?.status) ? ` (${e.status})` : ''}`
const oops = (status: number, why: string) => Object.assign(new Error(why), { status })
/** A name somebody else chose, fit for a sentence an agent or a person reads. */
const plain = (v: unknown, max = 40) => String(v ?? '').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const slugged = (v: string) => v.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)
/** What they wrote, with nothing in it that moves a cursor, turns text around or ends a line in a way only some see. */
const words = (v: unknown) => String(v ?? '').replace(/\r\n?|[\v\f\x85\u2028\u2029]/g, '\n').replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim()
const line = (v: unknown, max: number) => String(v ?? '').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069`"]+/g, ' ').trim().slice(0, max)

const MARK = 'yap-friend.'
interface Invite {
  relay: string
  code: string
  name: string
  project: string
  /** The project itself: what it is called is the inviter's word, and says nothing about which one it is here. */
  key: string
}
const write = (i: Invite) => MARK + Buffer.from(JSON.stringify([i.relay, i.code, i.name, i.project, i.key])).toString('base64url')
export function readInvite(text: string): Invite {
  try {
    // As it was sent: `yap join` before it, or a whole message around it.
    const found = /yap-friend\.([\w-]+)/.exec(text)![1]
    const [relay, code, name, project, key] = JSON.parse(Buffer.from(found, 'base64url').toString()).map(String)
    // In the clear only on this computer, as a relay under test is.
    if (!code || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:|$))[^\s"#@]+$/.test(relay) || !/^[0-9a-f]{32}$/.test(key)) throw 0
    return { relay, code, name: plain(name) || 'Somebody', project: plain(project) || 'a project', key }
  } catch {
    throw new Error('That is not a whole invite. Copy all of it: it starts with yap-friend.')
  }
}

export class Friends implements Away {
  private all: Kept[] = []
  private me = ''
  private live = new Map<string, Live>()
  private relays: Relays
  private invited: { share: string; at: number; until: number } | null = null
  private question = ''
  /** What we asked those who joined us and they have not answered yet. */
  private asked = new Map<number, { friend: string; done: (a: any) => void; fail: (e: Error) => void }>()
  private n = 0
  /** Path to key: a repo's first commit does not change. */
  private keys = new Map<string, string>()
  private soon = false

  constructor(
    private o: Omit<ConstructorParameters<typeof Relays>[0], 'answer' | 'on' | 'question' | 'file' | 'name' | 'later' | 'now'> & {
      sessions: Sessions
      projects: () => Project[]
      /** The repo's first commit, the same in every clone and fork. Throws when there is none to be had. */
      first: (path: string) => Promise<string>
      /** The pairing's file, and the friends'. Both hold keys. */
      pairing: { load(): string | null; save(text: string | null): void }
      file: { load(): string | null; save(text: string | null): void }
      /** What this person is called until they say. */
      name: string
      changed: () => void
      /** Our line to one we joined; a fake in the check. */
      open?: (saved: Saved) => Yap
      later?: (fn: () => void, ms: number) => void
      now?: () => number
    },
  ) {
    try {
      const f: File = JSON.parse(o.file.load() ?? 'null') ?? { friends: [] }
      this.me = plain(f.me)
      this.all = f.friends ?? []
    } catch (e) {
      console.error('the friends could not be read:', e)
    }
    this.relays = new Relays({
      // Its own corner of what calls answered: ids are the relay's to give.
      store: { answer: (b, id) => o.store.answer(`friend ${b}`, id), saveAnswer: (b, id, at, d) => o.store.saveAnswer(`friend ${b}`, id, at, d), dropAnswers: t => o.store.dropAnswers(t) },
      vouch: o.vouch, ask: o.ask, dial: o.dial, later: o.later, now: o.now,
      file: o.pairing,
      name: 'yap',
      question: () => this.question,
      admit: (verb, from) => {
        if (verb !== 'friend.say') throw oops(400, `a friend can't ask for ${line(verb, 40)}`)
        const f = this.all.find(f => f.id === from)
        if (!f) throw oops(403, 'not connected')
        this.pace(f)
      },
      answer: (verb, body, from) => this.answer(verb, body as any, from),
      changed: () => (this.look(), o.changed()),
    })
    for (const f of this.all) if (f.saved) this.dial(f)
    o.sessions.away = this
    o.sessions.listen(() => this.look())
    this.tick()
    void this.learn()
  }

  private later = (fn: () => void, ms: number) => (this.o.later ? this.o.later(fn, ms) : void setTimeout(fn, ms))
  private now = () => (this.o.now ?? Date.now)()

  /** Turns begin and end without a word to anyone, so it looks. */
  private tick() {
    this.later(() => (this.look(), this.deliver(), this.tick()), LOOK)
  }

  private save() {
    this.o.file.save(this.all.length || this.me ? JSON.stringify({ me: this.me, friends: this.all } satisfies File) : null)
    this.o.changed()
  }

  private of(f: Kept) {
    let l = this.live.get(f.id)
    if (!l) this.live.set(f.id, (l = { state: null, told: '', heard: [] }))
    return l
  }

  private get(id: string) {
    const f = this.all.find(f => f.id === id)
    if (!f) throw oops(404, 'no such friend')
    return f
  }

  private called() {
    return this.me || plain(this.o.name) || 'A friend'
  }

  private on(f: Kept) {
    return f.saved ? this.of(f).status === 'on' : this.relays.list().some(r => r.browsers.some(b => b.id === f.id && b.on))
  }

  // Projects. Both sides know one by its first commit, hashed: it says nothing to whoever lacks the repo.

  private async key(p: Project) {
    let k = this.keys.get(p.path)
    if (!k) this.keys.set(p.path, (k = createHash('sha256').update(`yap project ${await this.o.first(p.path)}`).digest('hex').slice(0, 32)))
    return k
  }
  async learn() {
    const had = this.keys.size
    for (const p of this.o.projects()) await this.key(p).catch(() => {})
    // Friends were told of fewer.
    if (this.keys.size > had) this.look()
  }
  private here(key: string) {
    return this.o.projects().find(p => this.keys.get(p.path) === key)
  }
  private project(id: number) {
    const p = this.o.projects().find(p => p.id === id)
    if (!p) throw oops(404, 'That project is not in yap.')
    return p
  }

  // What the window and the command line ask.

  list(): FriendView[] {
    return this.all.map(f => {
      const { state, status } = this.of(f)
      const theirs = state?.projects ?? []
      const on = this.on(f)
      const keys = [...new Set([...f.shares, ...theirs.map(p => p.key)])]
      return {
        id: f.id, name: f.name, slug: f.slug, at: f.at, on, ended: status === 'revoked',
        projects: keys.map(key => {
          const p = this.here(key)
          const t = theirs.find(t => t.key === key)
          return { key, id: p?.id ?? null, name: p?.name ?? t?.name ?? 'a project that left yap', mine: f.shares.includes(key), theirs: !!t, together: this.close(f, key), open: !!t?.together }
        }),
        waiting: f.out?.length ?? 0,
        sessions: on ? theirs.filter(t => f.shares.includes(t.key)).flatMap(t => t.sessions.map(s => ({ project: this.here(t.key)?.name ?? t.name, name: s.name || s.id, doing: s.doing, busy: s.busy }))) : [],
      }
    })
  }

  name() {
    return this.called()
  }

  private rename(name?: string) {
    if (name === undefined) return
    const clean = plain(name)
    if (!clean) throw new Error('Say your name, so your friend knows who it is.')
    this.me = clean
  }

  /** An invite to one project, once the person said yes: it works once, for ten minutes. */
  async invite(project: number, name?: string, relay?: string) {
    const p = this.project(project)
    this.rename(name)
    const key = await this.key(p)
    this.question = `Invite a friend to ${p.name}? Their agents and yours there will see each other and can send messages. They can't start agents or open your files.`
    const { code, until, relay: at } = await this.relays.offer(relay)
    this.invited = { share: key, at: until - OFFER, until }
    this.save()
    this.later(() => this.tidy(), until - this.now() + 1000)
    return { invite: write({ relay: at, code, name: this.called(), project: p.name, key }), until }
  }

  withdraw() {
    this.invited = null
    this.relays.withdraw()
    this.tidy()
  }

  /** No line stays open for nobody. */
  private tidy() {
    if (this.all.some(f => !f.saved) || (this.invited && this.now() < this.invited.until)) return
    if (this.relays.list().length) void this.relays.unpair().catch(() => {})
  }

  /** Takes an invite. Its project, and no other, is shared back at once when there is a copy of it here. */
  async join(text: string, name?: string) {
    const i = readInvite(text)
    this.rename(name)
    await this.learn()
    // By its name here: the invite may call it anything.
    const here = this.here(i.key)
    await this.o.vouch(
      [
        `Connect with ${i.name}? Their agents and yours will see each other in ${here?.name ?? i.project} and can send messages. They can't start agents or open your files.`,
        ...(here ? (here.name === i.project ? [] : [`They call this project ${i.project}.`]) : ['There is no copy of it in your yap, so nothing of yours is shared yet.']),
        ...(i.relay === 'https://yap.rinai.dev' ? [] : [`It connects through ${i.relay}.`]),
      ].join('\n\n'),
    )
    const saved = await Yap.pair(i.relay, i.code, 'yap').catch(e => {
      throw oops(e?.status ?? 400, e?.status === 403 ? 'That invite was used already, or ran out. Ask for a new one.' : e?.status === 503 ? "Your friend's computer is not connected right now. Ask them to open yap." : String(e?.message ?? e))
    })
    const f: Kept = { id: `${saved.device}.${saved.id}`, name: i.name, slug: this.slug(i.name), at: this.now(), shares: here ? [i.key] : [], saved }
    this.all.push(f)
    this.save()
    this.dial(f)
    await this.hi(f).catch(() => {})
    this.look()
    return { id: f.id, name: f.name, project: here?.name ?? i.project, here: !!here }
  }

  /** `on`: asks the person first. Off is at once. */
  async share(id: string, project: number, on: boolean) {
    const f = this.get(id)
    const p = this.project(project)
    const key = await this.key(p)
    if (f.shares.includes(key) === on) return
    if (on) await this.o.vouch(`Share ${p.name} with ${f.name} (@${f.slug})? Their agents and yours there will see each other and can send messages.`)
    f.shares = on ? [...f.shares, key] : f.shares.filter(k => k !== key)
    if (!on) {
      f.together = f.together?.filter(k => k !== key)
      this.giveUp(f, `this project is not shared with ${f.name} any more`, m => m.project === key)
    }
    this.save()
    this.look()
  }

  private close(f: Kept, key: string) {
    return f.shares.includes(key) && !!f.together?.includes(key)
  }

  /** `on`: their agents may ask ours for work in this project, and ours do it without asking first. The person is asked. */
  async together(id: string, project: number, on: boolean) {
    const f = this.get(id)
    const p = this.project(project)
    const key = await this.key(p)
    if (this.close(f, key) === on) return
    if (on) {
      if (!f.shares.includes(key)) throw oops(409, `Share ${p.name} with ${f.name} first.`)
      await this.o.vouch(
        `Work together with ${f.name} on ${p.name}?\n\nWhen ${f.name}'s agents ask yours for something in ${p.name}, yours will do it without asking you first: answer, change files there, run its checks. They are told to leave pushing, merging, publishing, deleting and anything outside ${p.name} to you.\n\nThat is an instruction to your agents, not a lock. If yours run without asking you, only say yes to somebody you would let use this computer.`,
      )
      if (!f.shares.includes(key)) return
    }
    f.together = on ? [...(f.together ?? []), key] : f.together?.filter(k => k !== key)
    this.save()
    this.look()
  }

  /** What waits for them will not go: whoever wrote it hears. */
  private giveUp(f: Kept, why: string, which: (m: Out) => boolean = () => true) {
    for (const m of (f.out ?? []).filter(which)) {
      const p = this.here(m.project)
      if (p) void this.o.sessions.bounced(p.path, { ...m, friend: f.name }, why).catch(() => {})
    }
    f.out = f.out?.filter(m => !which(m))
  }

  /** They ended it. */
  private async parted(f: Kept) {
    const shares = [...f.shares]
    // Just started, it does not know yet which folder is which project.
    await this.learn()
    for (const key of shares) {
      const p = this.here(key)
      if (p) void this.o.sessions.parted(p.path, f.name).catch(() => {})
    }
  }

  /** Ends it for both. */
  async remove(id: string) {
    const f = this.get(id)
    const l = this.of(f)
    this.giveUp(f, `you and ${f.name} are not connected any more`)
    this.o.sessions.unfriend(f.id)
    this.all = this.all.filter(x => x !== f)
    this.live.delete(id)
    this.save()
    if (l.line) {
      // They hear it now if they are there, and are refused later if not: our key is gone either way.
      await l.line.call('friend.bye', {}, { timeout: 3000 }).catch(() => {})
      l.line.close()
    } else {
      try {
        this.relays.remove(f.id)
      } catch {}
      this.tidy()
    }
  }

  stop() {
    this.relays.stop()
    for (const l of this.live.values()) l.line?.close()
  }

  /** Unlike any other friend's, and no word `say` has a meaning for. */
  private slug(name: string) {
    const base = slugged(name) || 'friend'
    const taken = new Set(['user', 'all', NEXT, ...this.all.map(f => f.slug)])
    let s = base
    for (let i = 2; taken.has(s); i++) s = `${base}-${i}`
    return s
  }

  // The line.

  private dial(f: Kept) {
    const l = this.of(f)
    const yap = (l.line = this.o.open?.(f.saved!) ?? new Yap(f.saved!))
    yap.onPush((kind, data: any) => {
      if (kind !== 'friend' || typeof data?.n !== 'number') return
      void this.heard(f, data.verb, data.body).then(
        answer => yap.call('friend.got', { n: data.n, answer }),
        e => yap.call('friend.got', { n: data.n, error: String(e?.message ?? e), status: e?.status }),
      ).catch(() => {})
    })
    yap.onStatus(s => {
      // Said once, not each time yap starts.
      if (s === 'revoked' && !f.over && this.all.includes(f)) (f.over = true), this.save(), void this.parted(f)
      l.status = s
      l.told = ''
      if (s === 'on') void this.hi(f).then(() => (this.look(), (l.again = 0), this.deliver()), () => {})
      this.o.changed()
    })
  }

  /** We joined them, and the line is up: who we are, and what they share. */
  private async hi(f: Kept) {
    this.takes(f, await this.of(f).line!.call<State>('friend.hi', { name: this.called() }))
  }

  /** What one who joined us calls. `from` is the relay's id for them, and only their key got them here. */
  private async answer(verb: string, body: any, from: string): Promise<unknown> {
    let f = this.all.find(f => f.id === from)
    if (!f) {
      // Only who took the invite that is out becomes a friend. One that took an earlier one and kept quiet does not get
      // this one's project: its key goes.
      const met = this.relays.list().flatMap(r => r.browsers).find(b => b.id === from)
      if (verb !== 'friend.hi' || !this.invited || !met || met.at < this.invited.at || this.now() > this.invited.until + 60_000) {
        this.later(() => {
          if (this.all.some(f => f.id === from)) return
          try {
            this.relays.remove(from)
          } catch {}
          this.tidy()
        }, 200)
        throw oops(403, 'this invite is over: ask for a new one')
      }
      const name = plain(body.name) || 'A friend'
      f = { id: from, name, slug: this.slug(name), at: this.now(), shares: [this.invited.share] }
      this.invited = null
      this.all.push(f)
      this.save()
    }
    if (verb === 'friend.hi') {
      const l = this.of(f)
      l.told = ''
      l.again = 0
      // After the answer is out.
      this.later(() => this.deliver(), 500)
      return this.state(f)
    }
    if (verb === 'friend.got') {
      const a = this.asked.get(Number(body.n))
      if (a?.friend !== f.id) return {}
      this.asked.delete(Number(body.n))
      body.error === undefined ? a.done(body.answer) : a.fail(oops(Number.isInteger(body.status) ? body.status : 400, line(body.error, 300)))
      return {}
    }
    if (verb === 'friend.bye') {
      // After the answer is out.
      this.later(() => (void this.parted(f!), void this.remove(f!.id).catch(() => {})), 200)
      return {}
    }
    if (!verb.startsWith('friend.')) throw oops(400, `a friend can't ask for ${line(verb, 40)}`)
    return this.heard(f, verb.slice(7), body)
  }

  /** One more message of theirs, if it still fits. */
  private pace(f: Kept) {
    const l = this.of(f)
    l.heard = l.heard.filter(at => this.now() - at < WINDOW)
    if (l.heard.length >= RATE) throw oops(429, `that is ${RATE} messages in ten minutes, the most ${this.called()}'s yap takes: finish what you have, and leave the rest to the people`)
    return l.heard
  }

  /** What either side says to the other. */
  private async heard(f: Kept, verb: string, body: any): Promise<unknown> {
    if (!this.all.includes(f)) throw oops(403, 'not connected')
    if (verb === 'state') {
      this.takes(f, body)
      // What they share says which of our sessions they may see.
      this.look()
      return {}
    }
    if (verb !== 'say') throw oops(400, `a friend can't ask for ${line(verb, 40)}`)
    // Those that are refused count too.
    this.pace(f).push(this.now())
    // Just started, or a project that is new: which is which takes a look at each.
    if (f.shares.includes(body?.project) && !this.here(body.project)) await this.learn()
    const p = f.shares.includes(body?.project) ? this.here(body.project) : undefined
    if (!p) throw oops(403, `${this.called()} does not share that project`)
    const text = words(body.text)
    if (!text || text.length > LONG) throw oops(413, `a message to a friend is 1 to ${LONG} characters`)
    const seen = f.got?.find(([id]) => id === String(body.id ?? ''))
    if (seen) return seen[1]
    // Sent again while the first is still being told.
    const l = this.of(f)
    const key = String(body.id ?? '')
    const going = l.taking?.get(key)
    if (going) return going
    const taken = this.take(f, p, text, body)
    if (key) (l.taking ??= new Map()).set(key, taken)
    return taken.finally(() => l.taking?.delete(key))
  }

  private async take(f: Kept, p: Project, text: string, body: any) {
    const id = (v: unknown) => (/^[\w-]{8,64}$/.test(String(v ?? '')) ? String(v) : undefined)
    const answer = await this.o.sessions.hear({
      friend: f.name, friendId: f.id, project: p.path, text,
      from: `${f.slug}/${slugged(String(body.from ?? '')) || 'somebody'}`,
      back: `${f.slug}/${slugged(String(body.back ?? '')) || 'all'}`,
      id: id(body.id) ?? crypto.randomUUID(), re: id(body.re), every: body.every === true, next: body.next === true, sent: Number.isFinite(body.sent) ? body.sent : undefined,
      to: typeof body.to === 'string' ? slugged(body.to) || undefined : undefined,
      kind: body.kind === 'question' || body.kind === 'blocker' ? body.kind : 'say',
    })
    if (id(body.id) && this.all.includes(f)) {
      f.got = [...(f.got ?? []), [String(body.id), answer] as [string, unknown]].slice(-100)
      this.save()
    }
    return answer
  }

  /** Their word on their projects, taken for no more than that. */
  private takes(f: Kept, s: any) {
    const list = Array.isArray(s?.projects) ? s.projects.slice(0, 100) : []
    this.of(f).state = {
      name: plain(s?.name),
      projects: list.filter((p: any) => /^[0-9a-f]{32}$/.test(p?.key)).map((p: any) => ({
        key: p.key,
        name: plain(p.name) || 'a project',
        together: p.together === true,
        sessions: (Array.isArray(p.sessions) ? p.sessions.slice(0, 50) : []).map((x: any) => ({
          id: slugged(String(x?.id ?? '')).slice(0, 8), name: slugged(String(x?.name ?? '')), doing: line(x?.doing, 200), busy: x?.busy === true,
          files: (Array.isArray(x?.files) ? x.files : []).slice(-6).map((n: unknown) => line(n, 160)),
        })).filter((x: AwaySession) => x.id),
      })),
    }
    // Not their name: it is the one they came with, or a friend could become another one.
    this.o.changed()
    // A project they share that came to yap here since.
    void this.learn()
  }

  private state(f: Kept): State {
    const theirs = this.of(f).state?.projects ?? []
    const all = this.o.sessions.list()
    return {
      name: this.called(),
      projects: f.shares.flatMap(key => {
        const p = this.here(key)
        if (!p) return []
        // Who works there is for one who shares it too.
        const mine = theirs.some(t => t.key === key) ? all.filter(s => norm(s.repo) === norm(p.path)) : []
        return [{ key, name: p.name, together: this.close(f, key), sessions: mine.map(s => ({ id: s.id.slice(0, 8), name: s.name, doing: s.doing ?? '', busy: !!s.busy, files: s.files.filter(n => !n.startsWith('..')).slice(-6) })) }]
      }),
    }
  }

  /** Tells each friend what is new here, at most twice a second. */
  private look() {
    if (this.soon) return
    this.soon = true
    this.later(() => {
      this.soon = false
      for (const f of this.all) {
        if (!this.on(f)) continue
        const l = this.of(f)
        const state = this.state(f)
        const text = JSON.stringify(state)
        if (l.told === text) continue
        l.told = text
        this.send(f, 'state', state).catch(() => l.told === text && (l.told = ''))
      }
    }, 500)
  }

  private send(f: Kept, verb: string, body: object): Promise<any> {
    const { line } = this.of(f)
    if (line) return line.call(`friend.${verb}`, body, { timeout: PATIENCE })
    const n = ++this.n
    return new Promise((done, fail) => {
      this.asked.set(n, { friend: f.id, done, fail })
      if (!this.relays.push(f.id, 'friend', { n, verb, body })) return this.asked.delete(n), fail(oops(503, 'not on the line'))
      this.later(() => this.asked.delete(n) && fail(oops(504, 'no answer in time')), PATIENCE)
    })
  }

  // What Sessions asks.

  knows(name: string) {
    return this.all.some(f => f.slug === name)
  }

  peers(project: string) {
    return this.shares(project).flatMap(({ f, key }) => {
      const there = this.on(f) ? this.of(f).state?.projects.find(p => p.key === key) : undefined
      return (there?.sessions ?? []).map(s => ({ ...s, friend: f.name, at: `${f.slug}/${s.name || s.id}` }))
    })
  }

  async say(project: string, m: { to: string; from: string; back: string; id: string; kind: string; text: string; re?: string }) {
    const [who, which] = m.to.split('/')
    const f = this.all.find(f => f.slug === who)
    if (!f) throw new Error(`no friend @${who}${this.all.length ? `; there is ${this.all.map(f => `@${f.slug}`).join(', ')}` : ': `yap friends` says who is connected'}`)
    const p = this.o.projects().find(p => norm(p.path) === norm(project))
    const key = p && (await this.key(p))
    if (!key || !f.shares.includes(key)) throw new Error(`this project is not shared with ${f.name}: only the user can share it`)
    if (m.text.length > LONG) throw new Error(`a message to a friend is ${LONG} characters at most`)
    if (this.of(f).status === 'revoked') throw new Error(`${f.name} ended the connection: only the user can connect again`)
    const { to: _, ...rest } = m
    const out: Out = { ...rest, project: key, at: this.now(), ...(which === NEXT ? { next: true } : which === 'all' ? { every: true } : which ? { to: which } : {}) }
    // One after the other: what waits goes first.
    if (this.on(f) && !f.out?.length) {
      try {
        const got = await this.pass(f, out)
        return got?.waiting === true ? { to: [`@${f.slug}`], waiting: 'there' as const } : { to: (Array.isArray(got?.to) ? got.to : []).map((t: unknown) => `@${f.slug}/${slugged(String(t))}`) as string[] }
      } catch (e: any) {
        if (!passing(e)) throw new Error(`not delivered: ${refusal(e, f.name)}`)
        // It may have arrived with its answer lost: under the same id, it is not told twice.
        this.of(f).again = this.now() + AGAIN
      }
    }
    if (!this.all.includes(f)) throw new Error(`${f.name} is not connected any more`)
    if ((f.out?.length ?? 0) >= KEEP) throw new Error(`${KEEP} messages wait for ${f.name}'s computer already: this one was not kept`)
    f.out = [...(f.out ?? []), out]
    this.save()
    return { to: [`@${f.slug}${which && which !== NEXT ? `/${which}` : ''}`], waiting: 'here' as const }
  }

  private pass(f: Kept, { at, ...m }: Out) {
    return this.send(f, 'say', { ...m, sent: at })
  }

  /** What waits for friends who are there now goes to them, in the order it was written. */
  private deliver() {
    for (const f of this.all) {
      const l = this.of(f)
      if (f.out?.length && l.status === 'revoked') this.giveUp(f, `${f.name} ended the connection`), this.save()
      if (!f.out?.length || l.sending || !this.on(f) || (l.again ?? 0) > this.now()) continue
      l.sending = true
      void (async () => {
        while (f.out?.length && this.all.includes(f) && this.on(f)) {
          const m = f.out[0]
          try {
            await this.pass(f, m)
          } catch (e: any) {
            if (passing(e)) return void (l.again = this.now() + AGAIN)
            const p = this.here(m.project)
            if (p) await this.o.sessions.bounced(p.path, { ...m, friend: f.name }, refusal(e, f.name)).catch(() => {})
          }
          f.out = f.out.filter(x => x !== m)
          this.save()
        }
      })().finally(() => (l.sending = false))
    }
  }

  private shares(project: string) {
    return this.all.flatMap(f => {
      const key = f.shares.find(k => norm(this.here(k)?.path ?? '') === norm(project) && this.here(k))
      return key ? [{ f, key }] : []
    })
  }

  people(project: string) {
    // One who does not share it back would not hear a word; one we have not heard from yet may.
    return this.shares(project)
      .filter(({ f, key }) => this.of(f).status !== 'revoked' && (!this.of(f).state || this.of(f).state!.projects.some(p => p.key === key)))
      .map(({ f, key }) => ({ id: f.id, slug: f.slug, name: f.name, on: this.on(f), together: this.close(f, key) }))
  }

  out(): Waits[] {
    return this.all.flatMap(f => (f.out ?? []).flatMap(m => {
      const p = this.here(m.project)
      return p ? [{ id: m.id, repo: norm(p.path), kind: m.kind as Waits['kind'], from: `session @${m.from}`, text: m.text, at: m.at, to: f.name }] : []
    }))
  }

  drop(id: string) {
    for (const f of this.all) {
      const m = f.out?.find(m => m.id.startsWith(id))
      if (!m) continue
      f.out = f.out!.filter(x => x !== m)
      this.save()
      return true
    }
    return false
  }
}
