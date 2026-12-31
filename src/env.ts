import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const home = resolve(process.env.YAP_HOME || join(homedir(), '.yap'))
// What yap starts runs in other folders.
if (process.env.YAP_HOME) process.env.YAP_HOME = home
export const port = Number(process.env.YAP_PORT ?? 4170)
// 127.0.0.1, not localhost: Windows tries ::1 first and the daemon only binds v4.
export const url = `http://127.0.0.1:${port}`

/** What a user can set with `yap config <key> <value>`, and what each is until they do. */
export const SETTINGS = {
  /** Background sessions (`spawn`) that may run at once. Each is a Claude Code session on the user's subscription. */
  spawns: 3,
  /** What the icon by the clock tells the person: everything, only an agent that asks, or nothing. */
  notify: 'all' as 'all' | 'asks' | 'off',
  /** The computer does not sleep while an agent works. */
  awake: true,
  /** An idle agent is woken to read another agent's message, not only at the person's next word. What the person writes always wakes it. */
  wake: true,
}
export type Settings = typeof SETTINGS

/** ~/.yap/config.json over the defaults. Read on every use, so a change needs no restart. */
export function settings(): Settings {
  let saved: Partial<Settings> = {}
  try {
    saved = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
  } catch {}
  return { ...SETTINGS, ...saved }
}

/** Changes what `patch` names, by a person's `yap config` or in the window. Throws on a value a setting can't take. */
export function setSettings(patch: Record<string, unknown>): Settings {
  const next = { ...settings() }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'spawns') {
      if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 50) throw new Error('spawns takes a whole number, 0 to 50; 0 starts none')
      next.spawns = value as number
    } else if (key === 'notify') {
      if (value !== 'all' && value !== 'asks' && value !== 'off') throw new Error('notify is all, asks or off')
      next.notify = value
    } else if (key === 'awake') {
      if (typeof value !== 'boolean') throw new Error('awake is true or false')
      next.awake = value
    } else if (key === 'wake') {
      if (typeof value !== 'boolean') throw new Error('wake is true or false')
      next.wake = value
    } else throw new Error(`no setting ${key}; there are ${Object.keys(SETTINGS).join(', ')}`)
  }
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'config.json'), JSON.stringify(next, null, 2) + '\n')
  return next
}

/** This copy of yap: the checkout or plugin install it runs from, and its release. */
export const dir = join(import.meta.dir, '..')
export const version: string = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version

/** Changes whenever the source does, so a client can tell it is talking to a daemon running older code. */
export const build = Math.max(...readdirSync(import.meta.dir).map(f => statSync(join(import.meta.dir, f)).mtimeMs))

// What a crew agent or a gate gets of the daemon's environment. The daemon is often started from inside a Claude
// Code session or a Herdr pane, so its environment carries their ids, sockets and tokens: enough for an agent to
// speak as that session or drive other panes. Plus whatever secrets the shell exported. YAP_PASS names more.
const KEEP = /^(path|pathext|systemroot|systemdrive|windir|comspec|os|processor_\w+|number_of_processors|programfiles.*|programdata|programw6432|commonprogram.*|allusersprofile|public|computername|username|userdomain\w*|userprofile|homedrive|homepath|appdata|localappdata|temp|tmp|tmpdir|psmodulepath|home|user|logname|shell|lang|lc_\w+|tz|term|xdg_\w+|nvm_\w+|volta_home|pnpm_home|bun_install|deno_dir|java_home|gopath|goroot|cargo_home|rustup_home|dotnet_root|pyenv\w*|chocolateyinstall|claude_config_dir|codex_home)$/i

export function childEnv(env: Record<string, string | undefined> = process.env) {
  const pass = new Set((env.YAP_PASS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean))
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined && (KEEP.test(k) || pass.has(k.toLowerCase()))) out[k] = v
  return out
}
