import { dlopen } from 'bun:ffi'
import { readFileSync, readdirSync } from 'node:fs'

// The first import of src/cli.ts. A `yap` typed in a folder is started by Bun with that folder's .env in its
// environment, and there is no flag to stop it: so what was not in the environment the process was given goes out again,
// before yap reads any of it or hands it to the daemon.

/** Asks the system, which Bun's own process.env is not: whether the process was started with this variable. */
function given(): (name: string) => boolean {
  if (process.platform === 'win32') {
    const k = dlopen('kernel32.dll', { GetEnvironmentVariableW: { args: ['ptr', 'ptr', 'u32'], returns: 'u32' } }).symbols
    return name => k.GetEnvironmentVariableW(Buffer.from(`${name}\0`, 'utf16le'), null, 0) > 0
  }
  if (process.platform === 'linux') {
    const names = new Set(readFileSync('/proc/self/environ', 'utf8').split('\0').map(v => v.split('=')[0]))
    return name => names.has(name)
  }
  const c = dlopen('libSystem.B.dylib', { getenv: { args: ['ptr'], returns: 'ptr' } }).symbols
  return name => c.getenv(Buffer.from(`${name}\0`)) !== null
}

if (!process.execArgv.includes('--no-env-file')) {
  let files: string[] = []
  try {
    files = readdirSync('.').filter(f => /^\.env(\.|$)/i.test(f))
  } catch {}
  if (files.length) {
    const was = given()
    for (const name of Object.keys(process.env)) if (!was(name)) delete process.env[name]
  }
}
