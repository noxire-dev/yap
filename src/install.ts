import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { dir, home } from './env'
import { FLAGS, hookLauncher, own, spawn, spawnSync, which } from './start'
import { login } from './startup'

// What install.sh and install.ps1 leave to yap itself, `yap update` and `yap uninstall`.

/** Where the installer puts yap. Any other place is somebody's own checkout, and yap changes nothing in it. */
const app = join(home, 'app')
const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}
export const installed = real(dir) === real(app)

export const INSTALLER = `   Windows, in PowerShell: irm https://raw.githubusercontent.com/noxire-dev/yap/main/install.ps1 | iex
   Mac or Linux, in a terminal: curl -fsSL https://raw.githubusercontent.com/noxire-dev/yap/main/install.sh | sh`

/** What a friend is sent: from nothing to connected. The same words as in src/app/app.js. */
export const steps = (invite: string) => `1. If you don't have yap, install it.
${INSTALLER}
2. Join: yap join ${invite}
   Or in yap's window: Connect a friend, then I have an invite, and paste this message.`

const bunHome = process.env.BUN_INSTALL || join(homedir(), '.bun')
const bun = () => which('bun') ?? process.execPath
/** Another of yap's commands, in a process of its own: after an update that is the new code. */
const yap = (...args: string[]) => spawnSync(own('cli.ts', ...args), { cwd: home, stdio: ['ignore', 'inherit', 'inherit'] }).success
const quiet = (...cmd: string[]) => spawnSync(cmd, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })

/** The `yap` command, the agents, and yap running. Run by the installer and after an update; twice does no harm. */
export function install() {
  if (Bun.semver.order(Bun.version, '1.2.3') < 0) throw new Error(`needs Bun 1.2.3 or later, and this is ${Bun.version}. Run \`bun upgrade\`, then this again`)
  const link = join(bunHome, 'install', 'global', 'node_modules', 'yap')
  if (existsSync(link) && real(link) !== real(dir)) throw new Error(`\`yap\` on this computer already runs from ${real(link)}. Update that one with \`git pull\` there. To use the installed one instead, run \`bun unlink\` there, then the installer again`)
  // Not again when it is there: on Windows the `yap` that runs an update could not be written over.
  if (!existsSync(link)) {
    const r = quiet(bun(), 'link')
    if (!r.success) throw new Error(`\`bun link\` failed: ${r.stderr.toString().trim()}`)
  }
  if (!yap('setup', '--installer') || !yap('start')) return false
  // The icon is a comfort: yap runs without it.
  if (process.platform === 'win32') yap('tray')
  return true
}

export function update() {
  if (!installed) throw new Error(`this yap runs from your own checkout, ${dir}: \`git pull\` there updates it`)
  const at = () => quiet('git', 'rev-parse', '--short', 'HEAD').stdout.toString().trim()
  const was = at()
  const r = quiet('git', 'pull', '-q', '--ff-only')
  if (!r.success) throw new Error(`couldn't update ${dir}: ${r.stderr.toString().trim()}`)
  const now = at()
  if (now === was) return `yap is up to date (${now})`
  if (!spawnSync(own('install.ts', 'update'), { cwd: home, stdio: ['ignore', 'inherit', 'inherit'] }).success) throw new Error('yap is updated, but not everything around it. What failed is above')
  return `yap is updated (${was} to ${now}). Agents that are open get it when you start them again`
}

/** Drops yap's groups from Codex's hooks.json, or null when there are none. */
export function withoutHooks(cfg: any, command: string) {
  const ours = (g: unknown) => /"command":"yap hook \w+ codex"/.test(JSON.stringify(g)) || JSON.stringify(g).includes(JSON.stringify(command).slice(1, -1))
  const hooks = Object.fromEntries(Object.entries<unknown[]>(cfg?.hooks ?? {}).map(([k, gs]) => [k, gs.filter(g => !ours(g))] as const).filter(([, gs]) => gs.length))
  return JSON.stringify(hooks) === JSON.stringify(cfg?.hooks ?? {}) ? null : { ...cfg, hooks }
}

/** Everything the installer and `yap setup` put on this computer, but not what yap knows: friends, notes, chats. */
export function uninstall(yes: boolean) {
  // Refuses while agents work, before anything is gone.
  if (!yap('quit', ...(yes ? ['--yes'] : []))) throw new Error('nothing was taken out')
  const out: string[] = []
  const json = (file: string, change: (cfg: any) => any, what: string) => {
    if (!existsSync(file)) return
    try {
      const next = change(JSON.parse(readFileSync(file, 'utf8')))
      if (!next) return
      writeFileSync(file, JSON.stringify(next, null, 2) + '\n')
      out.push(`${what}: took yap out.`)
    } catch (e: any) {
      out.push(`${what}: left alone, ${file} can't be read or written (${e.message}).`)
    }
  }
  if (which('claude') && /\byap@yap\b/.test(quiet('claude', 'plugin', 'list').stdout.toString())) {
    const r = quiet('claude', 'plugin', 'uninstall', 'yap@yap')
    if (r.success) quiet('claude', 'plugin', 'marketplace', 'remove', 'yap')
    out.push(r.success ? 'Claude Code: took yap out.' : 'Claude Code: still has the plugin. Run `claude plugin uninstall yap@yap`.')
  }
  json(join(homedir(), '.codex', 'hooks.json'), cfg => withoutHooks(cfg, hookLauncher(home).command), 'Codex')
  json(join(homedir(), '.cursor', 'mcp.json'), cfg => {
    const had = JSON.stringify(cfg.mcpServers?.yap)
    // As in setup: any other `yap` there is the person's own.
    if (!had || !(had === '{"command":"yap","args":["mcp"]}' || had.includes('--no-env-file'))) return null
    const { yap: _, ...mcpServers } = cfg.mcpServers
    return { ...cfg, mcpServers }
  }, 'Cursor')
  // With YAP_HOME set this yap never wrote the login entry: it is another one's.
  const l = process.env.YAP_HOME ? null : login()
  if (l?.get()) l.set(null)
  quiet(bun(), 'unlink')
  // Windows holds on to the `yap` this was typed as until it ends.
  const shim = join(bunHome, 'bin', 'yap.exe')
  if (process.platform === 'win32' && existsSync(shim) && !existsSync(shim.replace(/exe$/, 'bunx')))
    spawn([bun(), ...FLAGS.slice(0, 1), '-e', `await Bun.sleep(2000); require('node:fs').rmSync(${JSON.stringify(shim)}, { force: true, maxRetries: 20, retryDelay: 500 })`], { cwd: home, detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }).unref()
  const gone = (p: string) => rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  gone(join(home, 'bin'))
  if (installed) gone(app)
  if (existsSync(join(bunHome, 'bin'))) out.push('Bun stays, in case something else runs on it.')
  out.push(`yap is off this computer.${installed ? '' : ` Your checkout ${dir} is untouched.`} Its notes, chats and friends are still in ${home}: delete that folder to forget them too.`)
  return out.join('\n')
}

if (import.meta.main) {
  try {
    if (!install()) process.exit(1)
    if (process.argv[2] !== 'update') console.log('\nyap is installed. Restart the agents you have open, and they see each other.\n\n  yap help             every command\n  yap invite           in a project: connect a friend, so your agents and theirs can talk\n  yap update           get the newest yap\n  yap uninstall        take it out again')
  } catch (e: any) {
    console.error(`yap: ${e?.message ?? e}`)
    process.exit(1)
  }
}
