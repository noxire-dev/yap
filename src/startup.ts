import { join } from 'node:path'

/** What runs when the person logs in. The registry at the edge; a fake in the check. */
export interface Login {
  get(): boolean
  set(command: string | null): boolean
}

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const reg = (...args: string[]) => Bun.spawnSync(['reg', ...args], { stdout: 'ignore', stderr: 'ignore', windowsHide: true }).exitCode === 0

/** Windows: a value under the user's own Run key. No admin, and Task Manager's Startup tab lists it and turns it off. */
export const windowsLogin: Login = {
  get: () => reg('query', KEY, '/v', 'yap'),
  set: command => (command ? reg('add', KEY, '/v', 'yap', '/t', 'REG_SZ', '/d', command, '/f') : reg('delete', KEY, '/v', 'yap', '/f')),
}

/** Starts the daemon with no console window. The bun on the PATH, not this process's: a package manager's has the version in its path, gone at the next upgrade. */
export const startCommand = (bun = Bun.which('bun') ?? process.execPath, cli = join(import.meta.dir, 'cli.ts')) => `conhost.exe --headless "${bun}" "${cli}" start`

// ponytail: Windows only; a LaunchAgent and an XDG autostart file when someone pairs a Mac or a Linux machine.
export const login = (): Login | null => (process.platform === 'win32' ? windowsLogin : null)
