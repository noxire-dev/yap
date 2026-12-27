import { spawnSync } from './start'

/** What runs when the person logs in. The registry at the edge; a fake in the check. */
export interface Login {
  /** The command that runs, null when none does. */
  value(): string | null
  get(): boolean
  set(command: string | null): boolean
}

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const reg = (...args: string[]) => spawnSync(['reg', ...args], { stdout: 'pipe', stderr: 'ignore', windowsHide: true })
const read = () => {
  const r = reg('query', KEY, '/v', 'yap')
  return r.exitCode === 0 ? (/REG_(?:EXPAND_)?SZ\s+(.*)/.exec(r.stdout.toString())?.[1].trim() ?? '') : null
}

/** Windows: a value under the user's own Run key. No admin, and Task Manager's Startup tab lists it and turns it off. */
export const windowsLogin: Login = {
  value: read,
  get: () => read() !== null,
  set: command => reg(...(command ? ['add', KEY, '/v', 'yap', '/t', 'REG_SZ', '/d', command, '/f'] : ['delete', KEY, '/v', 'yap', '/f'])).exitCode === 0,
}

/** What an older yap put there: yap with no icon, through conhost. */
export const outdated = (command: string | null) => !!command && /^conhost\.exe --headless .*\bstart$/.test(command)

// ponytail: Windows only; a LaunchAgent and an XDG autostart file when someone pairs a Mac or a Linux machine.
export const login = (): Login | null => (process.platform === 'win32' ? windowsLogin : null)
