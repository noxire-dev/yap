import { copyFileSync, existsSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
/** The path as the file system spells it: long names, real case. */
const real = (p: string) => {
  try {
    return realpathSync.native(p)
  } catch {
    return resolve(p)
  }
}
import { type Gh, spawnGh } from './board'
import { childEnv } from './env'
import type { Change, Ran, Workspace } from './ports'
import { spawn, spawnSync } from './start'

// windowsHide: the daemon has no console, so without it every child would open a visible one.
async function sh(cmd: string[], cwd: string, env?: Record<string, string>, signal?: AbortSignal): Promise<Ran & { code: number; out: string }> {
  const p = spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true, signal, ...(env ? { env: { ...process.env, ...env } } : {}) })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  return { ok: code === 0, log: (out + err).trim(), code, out }
}

const git = (cwd: string, ...args: string[]) => sh(['git', ...args], cwd)

const GATE_TIMEOUT = 15 * 60_000
const PUSH_TIMEOUT = 5 * 60_000
const FETCH_TIMEOUT = 60_000
/** Nobody is at the machine to answer a sign-in prompt, git's own or the credential manager's window. */
const ASK_NOBODY = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
/** The hooks can live in the worktree (husky), where a sandboxed agent writes: its edit must not run outside its sandbox. */
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']
/** A remote's URL can carry a token, and this text goes to the web. */
const bare = (log: string) => log.replace(/\/\/[^/@\s]+@/g, '//')

/** `git diff-tree --raw --numstat -z` and the same diff's patch, as one list. Both list the files in one order. */
function changesOf(listed: string, patch: string): Change[] {
  const t = listed.split('\0')
  const files: (Change & { type: string })[] = []
  let i = 0
  while (t[i]?.startsWith(':')) {
    const type = t[i++].split(' ')[4][0]
    const from = type === 'R' ? t[i++] : undefined
    const status = type === 'A' ? 'added' : type === 'D' ? 'deleted' : type === 'R' ? 'renamed' : 'modified'
    files.push({ path: t[i++], ...(from === undefined ? {} : { from }), status, additions: 0, deletions: 0, binary: false, patch: '', type })
  }
  // Split on '\n' itself: a regex's ^ also matches after a lone CR or U+2028 inside a line of the file.
  const chunks = `\n${patch}`.split('\ndiff --git ').slice(1)
  const hunks = (chunk = '') => {
    const at = chunk.indexOf('\n@@ ')
    return at < 0 ? '' : chunk.slice(at + 1).replace(/\n$/, '')
  }
  return files.map(({ type, ...f }) => {
    const [added, deleted] = t[i++].split('\t')
    if (type === 'R') i += 2 // a rename's numstat has its two paths as entries of their own
    // A file that became a symlink is one entry and two patches: the old one deleted, the new one added.
    const body = [hunks(chunks.shift()), ...(type === 'T' ? [hunks(chunks.shift())] : [])].filter(Boolean).join('\n')
    return { ...f, additions: Number(added) || 0, deletions: Number(deleted) || 0, binary: added === '-', patch: body }
  })
}

export class LocalWorkspace implements Workspace {
  constructor(private gh: Gh = spawnGh) {}

  async root(dir: string) {
    if (!existsSync(dir)) return null
    const r = await git(dir, 'rev-parse', '--show-toplevel')
    return r.ok ? resolve(r.log) : null
  }

  async where(dir: string) {
    if (!existsSync(dir)) return null
    const r = await git(dir, 'rev-parse', '--show-toplevel', '--git-common-dir')
    const [top, common] = r.log.split(/\r?\n/)
    // Through realpath: Windows can hand out one folder as C:\Users\RUNNER~1\... and C:\Users\runneradmin\..., and git
    // answers the main worktree's common dir relative to `dir` but another worktree's absolute.
    return r.ok && top && common ? { top: real(top), common: real(resolve(dir, common)) } : null
  }

  async changed(top: string) {
    // Not through sh(): its trim would eat the leading space of the first entry's status.
    const p = spawn(['git', 'status', '--porcelain', '-z', '--untracked-files=all'], { cwd: top, stdout: 'pipe', stderr: 'ignore', stdin: 'ignore', windowsHide: true })
    const text = await new Response(p.stdout).text()
    if ((await p.exited) !== 0) return []
    const out: { path: string; mtime: number }[] = []
    const parts = text.split('\u0000')
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i]
      if (e.length < 4) continue
      // A rename or copy carries its old path as the next entry.
      if (e[0] === 'R' || e[0] === 'C') i++
      const path = join(top, e.slice(3))
      try {
        out.push({ path, mtime: statSync(path).mtimeMs })
      } catch {} // deleted
    }
    return out
  }

  /** The working tree as a git tree, untracked files included: `log` is its id, or why there is none. */
  private async tree(top: string): Promise<Ran> {
    // A copy of the real index keeps its stat cache, so `add -A` rehashes only what changed; the real one is untouched.
    const index = resolve(top, (await git(top, 'rev-parse', '--git-path', 'index')).log)
    const tmp = join(tmpdir(), `yap-index-${randomUUID()}`)
    try {
      if (existsSync(index)) copyFileSync(index, tmp)
      const env = { GIT_INDEX_FILE: tmp }
      const add = await sh(['git', 'add', '-A'], top, env)
      return add.ok ? await sh(['git', 'write-tree'], top, env) : add
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  async snapshot(top: string) {
    const tree = await this.tree(top)
    if (!tree.ok) return null
    // ponytail: each snapshot leaves an unreachable commit for git gc to collect.
    const c = await git(top, '-c', 'user.name=yap', '-c', 'user.email=yap@localhost', 'commit-tree', tree.log, '-p', 'HEAD', '-m', 'yap snapshot')
    return c.ok ? c.log : null
  }

  async changes(dir: string, base: string) {
    if (!existsSync(dir)) throw new Error('the worktree is gone from this machine')
    const must = async (...args: string[]) => {
      const r = await git(dir, ...args)
      if (!r.ok) throw new Error(`git ${args.find(a => !a.startsWith('-'))}: ${r.log}`)
      return r.out
    }
    const tree = await this.tree(dir)
    if (!tree.ok) throw new Error(`git add: ${tree.log}`)
    const [head, committed] = (await must('rev-parse', 'HEAD', 'HEAD^{tree}')).trim().split(/\s+/)
    const from = await this.fork(dir, base, head)
    // Two fixed trees, so both reads agree whatever the agent does meanwhile. diff-tree, not diff: the user's own
    // diff settings (noprefix, an external tool, color) don't reach it.
    const diff = ['diff-tree', '-r', '-M', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short', '-U3']
    const [count, words, listed, patch] = await Promise.all([
      must('rev-list', '--count', `${from}..${head}`),
      must('log', '--reverse', '--no-color', '--format=%B%x00', `${from}..${head}`),
      must(...diff, '--raw', '--numstat', '-z', from, tree.log),
      must('-c', 'diff.suppressBlankEmpty=false', ...diff, '-p', from, tree.log),
    ])
    return { head, commits: Number(count), messages: words.split('\0').map(m => m.trim()).filter(Boolean), uncommitted: tree.log !== committed, files: changesOf(listed, patch) }
  }

  /** Where the branch at `head` left `base`: the later of here and origin, since an update merges whichever is ahead. */
  private async fork(dir: string, base: string, head: string) {
    const at = async (ref: string) => {
      const r = await git(dir, 'merge-base', ref, head)
      return r.ok ? r.log : null
    }
    const [here, there] = await Promise.all([at(`refs/heads/${base}`), at(`refs/remotes/origin/${base}`)])
    if (!here && !there) throw new Error(`git merge-base: the branch shares nothing with ${base}`)
    if (!here || !there || here === there) return (here ?? there)!
    return (await git(dir, 'merge-base', '--is-ancestor', there, here)).ok ? here : there
  }

  async tip(dir: string, base: string, fetch = false) {
    if (!existsSync(dir)) throw new Error('the worktree is gone from this machine')
    if (fetch && (await git(dir, 'remote', 'get-url', 'origin')).ok) {
      const r = await sh(['git', 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], dir, ASK_NOBODY, AbortSignal.timeout(FETCH_TIMEOUT))
      // A base that was never pushed is only here.
      if (!r.ok && !/couldn't find remote ref/i.test(r.log)) throw new Error(`git fetch: ${bare(r.log) || 'no answer'}`)
    }
    const refs = new Map((await git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', `refs/heads/${base}`, `refs/remotes/origin/${base}`)).log.split(/\r?\n/).map(l => l.split(' ') as [string, string]))
    const here = refs.get(`refs/heads/${base}`)
    const there = refs.get(`refs/remotes/origin/${base}`)
    if (!here && !there) throw new Error(`there is no branch ${base}`)
    if (!here || !there || here === there) return (here ?? there)!
    // Commits here that were never pushed count, unless the two went separate ways: a pull request lands on origin's.
    return (await git(dir, 'merge-base', '--is-ancestor', there, here)).ok ? here : there
  }

  async behind(dir: string, tip: string) {
    const r = await git(dir, 'rev-list', '--count', `HEAD..${tip}`)
    return r.ok ? Number(r.log) || 0 : 0
  }

  async update(dir: string, base: string, leave = false) {
    const tip = await this.tip(dir, base, true)
    if ((await git(dir, 'merge-base', '--is-ancestor', tip, 'HEAD')).ok) return { state: 'current' as const, files: [] }
    // Asked first without touching a file, where git can: an app running in the worktree doesn't see a merge come and go.
    const ahead = leave ? null : await this.conflicts(dir, 'HEAD', tip)
    if (ahead?.length) return { state: 'conflicts' as const, files: ahead }
    const merge = await git(dir, ...NO_HOOKS, 'merge', '--no-edit', '-m', `Merge ${base}`, tip)
    if (merge.ok) return { state: 'updated' as const, files: [] }
    const files = (await git(dir, 'diff', '--name-only', '--diff-filter=U', '-z')).out.split('\0').filter(Boolean)
    if (!files.length || !leave) await git(dir, 'merge', '--abort')
    if (!files.length) throw new Error(`git merge: ${merge.log}`)
    return { state: 'conflicts' as const, files }
  }

  async commit(dir: string, message: string): Promise<Ran & { sha?: string; left?: string[] }> {
    const add = await git(dir, 'add', '-A')
    if (!add.ok) return add
    const merging = (await git(dir, 'rev-parse', '--quiet', '--verify', 'MERGE_HEAD')).ok
    if (merging) {
      const marks = (await git(dir, 'diff', '--cached', '--check')).out.split(/\r?\n/).filter(l => l.includes('leftover conflict marker'))
      const left = [...new Set(marks.map(l => l.replace(/:\d+: .*/, '')))]
      if (left.length) return { ok: false, log: `conflicts are left in ${left.join(', ')}`, left }
    } else if ((await git(dir, 'diff', '--cached', '--quiet')).ok) return { ok: true, log: '' }
    const r = await git(dir, ...NO_HOOKS, 'commit', '-m', message)
    return r.ok ? { ok: true, log: '', sha: await this.head(dir) } : { ok: false, log: `git commit: ${r.log}` }
  }

  async push(dir: string, sha: string, branch: string) {
    const push = sh(['git', 'push', 'origin', `${sha}:refs/heads/${branch}`], dir, ASK_NOBODY, AbortSignal.timeout(PUSH_TIMEOUT))
    // A helper git leaves behind can hold the output open past the kill, so the wait ends on its own clock.
    let timer: Timer | undefined
    const late = new Promise<Ran>(r => (timer = setTimeout(() => r({ ok: false, log: 'it took more than five minutes' }), PUSH_TIMEOUT)))
    const r = await Promise.race([push, late]).finally(() => clearTimeout(timer))
    return { ok: r.ok, log: bare(r.log) }
  }

  async pull(slug: string, pr: { branch: string; base: string; title: string; body: string }) {
    // The API with JSON on stdin, not `gh pr create`: a title that starts with a dash or holds quotes is only data.
    // The slug is always github.com's, whatever GH_HOST says.
    const api = async (args: string[], input?: string) => {
      const r = await this.gh(['api', '--hostname', 'github.com', `repos/${slug}/pulls`, ...args], input)
      if (!r.ok) throw new Error(`gh: ${r.out || 'no answer'}`)
      const [number, url] = r.out.split(/\s+/)
      return url ? { number: Number(number), url } : null
    }
    // One may be there already: opened, and the answer lost to a restart.
    const there = await api(['-X', 'GET', '-f', `head=${slug.split('/')[0]}:${pr.branch}`, '-f', 'state=all', '--jq', '.[0:1][] | .number, .html_url'])
    if (there) return there
    const made = await api(['-X', 'POST', '--input', '-', '--jq', '.number, .html_url'], JSON.stringify({ title: pr.title, body: pr.body, head: pr.branch, base: pr.base }))
    if (!made) throw new Error('gh: opened, but it did not say which pull request')
    return made
  }

  async conflicts(dir: string, a: string, b: string) {
    const r = await git(dir, 'merge-tree', '--write-tree', '--name-only', '--no-messages', a, b)
    // 0 merges cleanly, 1 conflicts with the file names after the tree id; anything else (git before 2.38) is unknown.
    if (r.code === 0) return []
    return r.code === 1 ? [...new Set(r.out.split(/\r?\n/).slice(1).filter(Boolean))] : null
  }

  async init(dir: string) {
    for (const args of [['init', '-b', 'main'], ['add', '-A'], ['commit', '--allow-empty', '-m', 'yap: first commit']]) {
      const r = await git(dir, ...args)
      if (!r.ok) throw new Error(`git ${args[0]}: ${r.log}`)
    }
  }

  async slug(repo: string) {
    const r = await git(repo, 'remote', 'get-url', 'origin')
    return (r.ok && r.log.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/)?.[1]) || null
  }

  gateHint(repo: string) {
    const has = (f: string) => existsSync(join(repo, f))
    if (has('pyproject.toml') || has('pytest.ini')) return 'python -m pytest'
    try {
      if (!JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts?.test) return ''
    } catch {
      return ''
    }
    if (has('bun.lock') || has('bun.lockb')) return 'bun install --frozen-lockfile && bun run test'
    if (has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile && pnpm test'
    return 'npm install && npm test'
  }

  async branch(repo: string) {
    if (!existsSync(repo)) return null
    const r = await git(repo, 'symbolic-ref', '--short', 'HEAD')
    return r.ok ? r.log : null
  }

  async worktree(repo: string, dir: string, branch: string, base: string) {
    if (existsSync(dir)) return
    await git(repo, 'worktree', 'prune')
    const exists = (await git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)).ok
    const r = exists
      ? await git(repo, 'worktree', 'add', dir, branch)
      : await git(repo, 'worktree', 'add', '-b', branch, dir, base)
    if (!r.ok) throw new Error(`worktree: ${r.log}`)
  }

  async mergeBase(dir: string, base: string) {
    return (await git(dir, 'merge', '--no-edit', base)).ok
  }

  async commitAll(dir: string, message: string) {
    await git(dir, 'add', '-A')
    const r = await git(dir, 'commit', '-m', message)
    // "nothing to commit" exits non-zero; a clean tree is what counts.
    const dirty = (await git(dir, 'status', '--porcelain')).log
    return { ok: !dirty, log: r.log }
  }

  async diff(repo: string, base: string, branch: string) {
    return (await git(repo, 'diff', `${base}...${branch}`)).log
  }

  async head(dir: string) {
    return (await git(dir, 'rev-parse', 'HEAD')).log
  }

  async landed(repo: string, base: string, id: number) {
    const r = await git(repo, 'log', base, '-n', '1', '--format=%H', `--grep=^Ticket: ${id}$`)
    return (r.ok && r.log) || null
  }

  async discard(dir: string, to?: string) {
    await git(dir, 'reset', '--hard', ...(to ? [to] : []))
    await git(dir, 'clean', '-fd')
  }

  async squash(repo: string, scratch: string, base: string, branch: string, message: string) {
    if (!existsSync(scratch)) {
      await git(repo, 'worktree', 'prune')
      const r = await git(repo, 'worktree', 'add', '--detach', scratch, base)
      if (!r.ok) return r
    } else {
      // clean -fd keeps ignored files, so node_modules survives between gates.
      await this.discard(scratch)
      const r = await git(scratch, 'checkout', '--detach', base)
      if (!r.ok) return r
    }
    const merge = await git(scratch, 'merge', '--squash', branch)
    if (!merge.ok) {
      await this.discard(scratch)
      return { ok: false, log: `merge conflict against ${base}:\n${merge.log}` }
    }
    const commit = await git(scratch, 'commit', '-m', message)
    if (!commit.ok) return commit
    return { ok: true, log: '', sha: (await git(scratch, 'rev-parse', 'HEAD')).log }
  }

  /**
   * The gate. On timeout the whole process tree goes, not just the shell. A process the gate leaves running
   * (a dev server) can hold the output open forever, so the output is read for two seconds past exit at most.
   */
  async exec(dir: string, command: string) {
    const win = process.platform === 'win32'
    // cmd parses its own command line: hand it over verbatim, wrapped in the quotes /s strips, or Bun's escaping
    // of inner quotes (\") mangles the command and a failing gate can exit 0.
    const p = spawn(win ? ['cmd', '/d', '/s', '/c', `"${command}"`] : ['sh', '-c', command], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
      stdin: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
      // It runs code an agent wrote.
      env: { ...childEnv(), YAP_AGENT: '1' },
    })
    let buf = ''
    const dec = new TextDecoder()
    const pump = async (s: ReadableStream<Uint8Array>) => {
      for await (const c of s) buf += dec.decode(c, { stream: true })
    }
    const out = Promise.all([pump(p.stdout), pump(p.stderr)]).then(() => true)
    const timer = setTimeout(() => {
      // ponytail: POSIX kills the shell only; a process group needs a detached spawn if gates leak there too.
      if (win) spawnSync(['taskkill', '/T', '/F', '/PID', String(p.pid)], { windowsHide: true })
      else p.kill('SIGKILL')
    }, GATE_TIMEOUT)
    const code = await p.exited
    clearTimeout(timer)
    const whole = await Promise.race([out, Bun.sleep(2000).then(() => false)])
    return { ok: code === 0, log: buf.trim() + (whole ? '' : '\n(a process the gate started is still running)') }
  }

  async advance(repo: string, base: string, sha: string) {
    // Wherever base is checked out (the main checkout or another worktree), move it there, so that tree follows.
    const list = (await git(repo, 'worktree', 'list', '--porcelain')).log.split(/\r?\n\r?\n/)
    const at = list.find(w => w.includes(`\nbranch refs/heads/${base}`))?.match(/^worktree (.+)$/m)?.[1]
    if (at) return git(at, 'merge', '--ff-only', sha)
    // base isn't checked out: compare-and-swap the ref against the commit the gate built on.
    const parent = (await git(repo, 'rev-parse', `${sha}^`)).log
    return git(repo, 'update-ref', `refs/heads/${base}`, sha, parent)
  }

  async cleanup(repo: string, dir: string, branch?: string) {
    await git(repo, 'worktree', 'remove', '--force', dir)
    if (branch) await git(repo, 'branch', '-D', branch)
  }
}
