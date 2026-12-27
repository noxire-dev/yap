import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dir, home, version } from './env'
import { spawn, spawnSync, which } from './start'
import { type Login, login, outdated } from './startup'

// yap's icon by the clock (tray/yap.cs), built on this computer: Windows carries the compiler.
const bin = join(home, 'bin')
const exe = join(bin, 'yap.exe')
const CSC = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')

/** Whether the icon is there now. Windows removes the file with the process; the id covers a computer that lost power. */
export function trayOn(at = home) {
  try {
    const pid = Number(readFileSync(join(at, 'tray.pid'), 'utf8'))
    return pid > 0 && process.kill(pid, 0)
  } catch {
    return false
  }
}

/** The exe's name, version and maker, as Windows shows them in a notification and in Task Manager. */
export const about = (v: string) => {
  const four = [...v.split(/[-+]/)[0].split('.'), '0', '0', '0'].slice(0, 4).map(n => Number(n) || 0).join('.')
  return `using System.Reflection;
[assembly: AssemblyTitle("yap")]
[assembly: AssemblyProduct("yap")]
[assembly: AssemblyCompany("yap")]
[assembly: AssemblyVersion("${four}")]
[assembly: AssemblyFileVersion("${four}")]
[assembly: AssemblyInformationalVersion("${v.replace(/[^\w.+-]/g, '')}")]
`
}

/**
 * yap.exe, made again only when its source changed. True when it was. Windows lets a running exe be renamed but not
 * written, so the new one is built beside it and takes its name; the icon that runs stays the old one until it ends.
 */
export function build(): boolean {
  if (process.platform !== 'win32') throw new Error('the icon is only on Windows for now; `yap app` opens the window')
  const from = (f: string) => join(dir, 'tray', f)
  const ico = join(dir, 'assets', 'yap.ico')
  const stamp = Bun.hash([version, readFileSync(from('yap.cs')), readFileSync(from('yap.manifest')), readFileSync(ico)].map(x => Bun.hash(x)).join()).toString(16)
  const stampFile = join(bin, 'yap.stamp')
  mkdirSync(bin, { recursive: true })
  // The bun on the PATH, not this process's: a package manager's has the version in its path, gone at the next upgrade.
  writeFileSync(join(bin, 'yap.txt'), [which('bun') ?? process.execPath, join(dir, 'src', 'cli.ts'), join(dir, 'assets')].join('\r\n'))
  if (existsSync(exe) && existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp) return false
  if (!existsSync(CSC)) throw new Error(`the icon needs the .NET Framework 4 that comes with Windows, and ${CSC} is not there`)
  const fresh = join(bin, `yap.${process.pid}.exe`)
  const info = join(bin, `about.${process.pid}.cs`)
  try {
    writeFileSync(info, about(version))
    const refs = ['System.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll'].map(r => `/r:${r}`)
    const r = spawnSync([CSC, '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/warnaserror+', '/codepage:65001', `/out:${fresh}`, `/win32icon:${ico}`, `/win32manifest:${from('yap.manifest')}`, ...refs, from('yap.cs'), info], { windowsHide: true })
    if (r.exitCode !== 0) throw new Error(`the icon did not build: ${r.stdout.toString().trim().slice(0, 2000)}`)
    if (existsSync(exe)) renameSync(exe, join(bin, `yap.old-${Date.now()}.exe`))
    renameSync(fresh, exe)
    writeFileSync(stampFile, stamp)
  } finally {
    rmSync(info, { force: true })
    rmSync(fresh, { force: true })
  }
  for (const old of new Bun.Glob('yap.old-*.exe').scanSync(bin)) {
    try {
      rmSync(join(bin, old))
    } catch {} // still running; the next build takes it
  }
  return true
}

/** The icon's environment: the person's, without the ids of the agent session this may have been typed in. */
const own = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(YAP_SESSION|YAP_AGENT|CLAUDECODE|CLAUDE_CODE_.*|CODEX_THREAD_ID)$/i.test(k)))

/** Puts the icon by the clock; it starts yap itself. An icon from an older yap makes way for the new one. */
export async function tray(): Promise<'started' | 'already' | 'renewed'> {
  const rebuilt = build()
  const on = trayOn()
  if (on && !rebuilt) return 'already'
  if (on) leave()
  // Not windowsHide: Windows would keep its first window hidden too, and that is the question Quit asks.
  // From home: the folder this was typed in is not the icon's, and Windows would look there for programs.
  spawn([exe, 'tray'], { cwd: home, detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: own() }).unref()
  for (let i = 0; i < 100; i++) {
    if (trayOn()) return on ? 'renewed' : 'started'
    await Bun.sleep(100)
  }
  throw new Error(`the icon did not start. See ${join(home, 'daemon.log')}`)
}

/** Takes the icon away and leaves yap running. True when there was one. */
export function leave() {
  if (!trayOn()) return false
  if (spawnSync([exe, 'quit'], { windowsHide: true }).exitCode !== 0) throw new Error('the icon did not go away; end yap in Task Manager')
  return true
}

/** What runs at login: the icon, which starts yap. */
export function loginCommand() {
  build()
  return `"${exe}" tray`
}

/** An older yap's login entry becomes the icon. True when it did; one the person turned off stays off. */
export function renewLogin(l: Login | null = login(), command = loginCommand) {
  return !!l && outdated(l.value()) && l.set(command())
}

/** How many of the window's agents end with yap: the chats. Background sessions are counted by the caller, a terminal's go on. */
export const chatting = (agents: { kind: string; state: string }[]) => agents.filter(a => a.kind === 'chat' && a.state === 'working').length

/** What `yap quit` says instead of quitting while something runs, null when nothing does. */
export function busy(working: number) {
  return working ? `${working === 1 ? '1 agent is' : `${working} agents are`} working and would stop where ${working === 1 ? 'it is' : 'they are'}. \`yap quit --yes\` quits anyway` : null
}
