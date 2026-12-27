import { delimiter, isAbsolute, join, resolve } from 'node:path'

// Every program yap starts goes through here (src/repo.check.ts holds the rest of src/ to it). yap works in folders
// other people wrote, and Windows looks for a program in the folder it is started in before it looks on the PATH.

const WIN = process.platform === 'win32'
const ROOT = process.env.SystemRoot ?? 'C:\\Windows'
/** Where Windows itself looks when the PATH has lost them. */
const SYSTEM = WIN ? [join(ROOT, 'System32'), ROOT, join(ROOT, 'System32', 'WindowsPowerShell', 'v1.0')] : []

/** The program's full path, or null. Looked up on each call, so one installed a moment ago is found. */
export function which(name: string) {
  // `.` or `node_modules/.bin` on the PATH means the folder yap happens to stand in.
  const places = (process.env.PATH ?? '').split(delimiter).map(p => p.replace(/^"(.*)"$/, '$1')).filter(p => isAbsolute(p))
  return Bun.which(name, { PATH: [...places, ...SYSTEM].join(delimiter) })
}

function ready(cmd: string[], o: any = {}): [string[], any] {
  const [name, ...args] = cmd
  const at = /[\\/]/.test(name) ? resolve(name) : which(name)
  if (!at) throw Object.assign(new Error(`${name} is not on this computer's PATH`), { code: 'ENOENT' })
  // An npm shim is a .cmd that starts `node` by its bare name: this has cmd leave the folder out of that too.
  if (WIN && /\.(cmd|bat)$/i.test(at)) o = { ...o, env: { ...(o.env ?? process.env), NoDefaultCurrentDirectoryInExePath: '1' } }
  return [[at, ...args], o]
}

/** Bun.spawn, with the program found on the PATH and never in the folder it runs in. */
export const spawn = ((cmd: string[], o?: any) => Bun.spawn(...ready(cmd, o))) as unknown as <
  const In extends Bun.Spawn.Writable = 'ignore',
  const Out extends Bun.Spawn.Readable = 'pipe',
  const Err extends Bun.Spawn.Readable = 'inherit',
>(cmd: string[], o?: Bun.Spawn.SpawnOptions<In, Out, Err>) => Bun.Subprocess<In, Out, Err>

export const spawnSync = ((cmd: string[], o?: any) => Bun.spawnSync(...ready(cmd, o))) as unknown as (cmd: string[], o?: object) => Bun.SyncSubprocess<'pipe', 'pipe'>

/** Bun's flags to read no .env and no bunfig.toml from the folder it is started in: the second can name code to run. */
export const FLAGS = ['--no-env-file', `--config=${join(import.meta.dir, 'empty.toml')}`]

/** The line that runs one of yap's own files. */
export const own = (file: string, ...args: string[]) => [process.execPath, ...FLAGS, join(import.meta.dir, file), ...args]

/** The same for a line that is written down and used later: a package manager's bun has the version in its path, gone at the next upgrade. */
export const kept = (file: string, ...args: string[]) => [which('bun') ?? process.execPath, ...own(file, ...args).slice(1)]

/** The hook command for an agent that runs it through cmd or sh, `yap` never looked up by name. Its file goes into yap's home. */
export function hookLauncher(home: string, line = kept('cli.ts', 'hook'), win = WIN): { file: string; text: string; command: string } {
  if (!win) {
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
    const file = join(home, 'bin', 'hook')
    return { file, text: `#!/bin/sh\nexec ${line.map(q).join(' ')} "$@"\n`, command: `sh ${q(file)}` }
  }
  const file = join(home, 'bin', 'hook.cmd')
  const run = line.map(a => `"${a.replace(/%/g, '%%')}"`).join(' ')
  // cmd reads a batch file in the console's code page, line by line.
  const utf8 = /[^\x00-\x7f]/.test(run) ? 'chcp 65001 >nul\r\n' : ''
  // No quotes in the command: an agent may quote the whole line again on its way to cmd. A caret does as well.
  return { file, text: `@echo off\r\n${utf8}${run} %*\r\n`, command: file.replace(/\//g, '\\').replace(/[ &()^,;=!']/g, '^$&') }
}
