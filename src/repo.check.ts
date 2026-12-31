// The repo's own rules, run: what AGENTS.md's "Hit every surface" asks for that a file can show.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { INSTALLER } from './install'
import { ALL } from './wire'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const spec = read('docs/yap.md')
const sdk = read('sdk/local.ts')
const mcp = read('src/mcp.ts')
const cli = read('src/cli.ts')

// Every verb /yap takes is in the spec and the SDK.
for (const v of ALL) {
  assert.ok(spec.includes(`\`${v}\``), `docs/yap.md never names the verb ${v}`)
  assert.ok(sdk.includes(`'${v}'`), `sdk/local.ts never calls the verb ${v}`)
}

// Every remote verb is in the spec and the web client.
const web = read('sdk/remote.ts')
const remoteVerbs = new Set([...read('src/bridge.ts').matchAll(/^ {4}(?:verbs\.(\w+)|verbs\['([\w.]+)'\]) = |^ {4}(\w+): (?:async )?(?:b|\(\)) =>/gm)].map(m => m[1] ?? m[2] ?? m[3]))
assert.ok(remoteVerbs.has('hello') && remoteVerbs.has('chat.pr') && remoteVerbs.has('say'), 'the remote verbs are read from src/bridge.ts')
for (const v of remoteVerbs) {
  assert.ok(spec.includes(`| \`${v}\` |`), `docs/yap.md's remote table never names ${v}`)
  assert.ok(web.includes(`'${v}'`), `sdk/remote.ts never calls ${v}`)
}

// Every MCP tool is listed in the spec's yap mcp paragraph.
for (const [, tool] of mcp.matchAll(/name: '(yap_\w+)'/g)) assert.ok(spec.includes(tool), `docs/yap.md never names the MCP tool ${tool}`)

// Every yap command the usage text lists has a branch that runs it.
const usage = cli.slice(cli.indexOf('const USAGE'), cli.indexOf('`', cli.indexOf('`', cli.indexOf('const USAGE')) + 1))
for (const [, cmd] of usage.matchAll(/^yap (\w[\w-]*)/gm)) assert.ok(cli.includes(`cmd === '${cmd}'`), `yap ${cmd} is in the usage but nothing runs it`)

// A program is started through src/start.ts, which finds it on the PATH: by its bare name, Windows would first take one
// of that name in the folder yap works in, and that folder is somebody's repo.
for (const f of readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.ts') && !f.endsWith('.check.ts') && f !== 'start.ts'))
  assert.ok(!/\bBun\.(spawn|which|\$)|child_process|from 'bun'/.test(read(`src/${f}`)), `src/${f} starts or looks up a program itself: use spawn, spawnSync or which of src/start.ts`)

// Bun starts yap with neither the .env nor the bunfig.toml of the folder an agent works in.
assert.equal(read('src/empty.toml').replace(/^#.*$/gm, '').trim(), '', 'src/empty.toml says something')
for (const [, line] of read('hooks/hooks.json').matchAll(/\bbun ([^;>]*)/g)) assert.match(line, /^--no-env-file \\"--config=\$\{CLAUDE_PLUGIN_ROOT\}\/src\/empty\.toml\\" /, 'hooks/hooks.json starts bun without its flags')

// The plugin's hook script is LF: sh on Windows chokes on CRLF.
assert.ok(!read('hooks/yap.sh').includes('\r'), 'hooks/yap.sh has CRLF line endings')

assert.equal(JSON.parse(read('package.json')).version, JSON.parse(read('.claude-plugin/plugin.json')).version, 'one yap, one version: package.json and plugin.json differ')

// The installers: LF for sh, ASCII for Windows PowerShell, and the same two lines wherever a person reads them.
assert.ok(!read('install.sh').includes('\r'), 'install.sh has CRLF line endings')
assert.match(read('install.ps1'), /^[\x00-\x7f]*$/, 'install.ps1 is not ASCII')
for (const line of INSTALLER.split('\n').map(l => l.replace(/^.*?: +/, '')))
  for (const f of ['README.md', 'src/app/app.js', line.includes('.ps1') ? 'install.ps1' : 'install.sh']) assert.ok(read(f).includes(line), `${f} doesn't have the install line ${line}`)

console.log('repo ok')
