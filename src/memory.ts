import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Something written down that `recall` searches: a note on any repo's board, or a file Claude Code remembers by. */
export interface Memory {
  kind: 'note' | 'memory'
  /** A note's repo, by its directory's name; the file, for a memory. */
  where: string
  /** A note's id: `recall` with `#<id>` gives all of it. */
  id?: number
  author: string
  at: number
  text: string
}

/** Claude Code's own memory files, of every project under `dir` (`~/.claude`). MEMORY.md is only their index. */
export async function claudeMemories(dir: string): Promise<Memory[]> {
  const root = join(dir, 'projects')
  const ls = (d: string) => readdir(d).catch(() => [] as string[])
  const files = (await Promise.all((await ls(root)).map(async p => (await ls(join(root, p, 'memory'))).filter(f => f.endsWith('.md') && f !== 'MEMORY.md').map(f => join(root, p, 'memory', f))))).flat()
  const read = files.map(async (f): Promise<Memory[]> => {
    try {
      const [text, { mtimeMs }] = await Promise.all([readFile(f, 'utf8'), stat(f)])
      return [{ kind: 'memory', where: f, author: 'Claude', at: mtimeMs, text }]
    } catch {
      return [] // Taken away meanwhile.
    }
  })
  return (await Promise.all(read)).flat()
}

const split = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
const COMMON = new Set('a an and are as at be by did do does for from has have how i in is it of on or our that the their then this to vs was we were what when where which who why with you'.split(' '))
/** The same word, give or take its ending: "agents" finds "agent", "bench" finds "benchmarked". */
const same = (q: string, w: string) => w === q || (q.length > 3 && w.startsWith(q)) || (w.length > 3 && q.startsWith(w) && q.length - w.length < (w.length > 4 ? 5 : 3))
const LONG = 400

/** The best of `all` for `query`, best first, each cut to the part that matches: BM25, times how much of the question is in it. */
export function search(all: Memory[], query: string, most = 8): Memory[] {
  const asked = [...new Set(split(query))]
  const terms = asked.filter(w => !COMMON.has(w))
  if (!terms.length) terms.push(...asked)
  // A file's name says what it is about, and its folder which project.
  const docs = all.map(m => ({ m, words: split(`${m.kind === 'note' ? m.where : m.where.split(/[\\/]/).slice(-3).join(' ')} ${m.text}`) }))
  const mean = docs.reduce((n, d) => n + d.words.length, 0) / (docs.length || 1)
  const counts = docs.map(d => terms.map(t => d.words.reduce((n, w) => n + (same(t, w) ? 1 : 0), 0)))
  const rare = terms.map((_, i) => {
    const n = counts.filter(c => c[i]).length
    return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))
  })
  const ranked = docs
    .map(({ m, words }, d) => ({ m, score: (counts[d]!.filter(Boolean).length / terms.length) * counts[d]!.reduce((sum, n, i) => sum + (rare[i]! * n * 2.2) / (n + 1.2 * (0.25 + (0.75 * words.length) / mean)), 0) }))
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score || b.m.at - a.m.at)
  // One word in common with a long question is no answer: what is far behind the best is left out.
  return ranked
    .filter(r => r.score > ranked[0]!.score * 0.3)
    .slice(0, most)
    .map(({ m }) => ({ ...m, text: excerpt(m.text, terms) }))
}

/** The stretch of `text` with the most of `terms` in it, no more than LONG characters. */
function excerpt(text: string, terms: string[]) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/\s+/g, ' ').trim() || text
  if (body.length <= LONG) return body
  let best = { at: 0, n: -1 }
  for (let at = 0; at < body.length; at += LONG / 4) {
    const words = split(body.slice(at, at + LONG))
    const n = terms.filter(t => words.some(w => same(t, w))).length
    if (n > best.n) best = { at, n }
  }
  const from = best.at && body.indexOf(' ', best.at) + 1
  return `${from ? '…' : ''}${body.slice(from, from + LONG).trim()}${from + LONG < body.length ? '…' : ''}`
}

/** What an agent or a person reads, whoever asked. */
export function told(found: Memory[], now: number) {
  const days = (at: number) => Math.max(0, Math.floor((now - at) / 86_400_000))
  return found.map(m => `${m.kind === 'note' ? `#${m.id} in ${m.where}, ${m.author}` : m.where}, ${days(m.at) ? `${days(m.at)}d ago` : 'today'}\n  ${m.text.split('\n').join('\n  ')}`).join('\n')
}
export const HINT = 'True when it was written: check it before you act on it. `yap recall #<id>` has a note in full, a file you can open. It comes from all of this person\'s repos, so none of it goes to a friend\'s agent.'
