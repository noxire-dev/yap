import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { GH_ENV } from './board'
import { childEnv } from './env'
import type { Agent, AgentInfo, AgentRun, AgentRunner } from './ports'
import { killTree } from './run'
import { spawn, which } from './start'

/** Stopping an agent ends what it started too: a shell it left behind would hold its worktree. */
function leash(p: Bun.Subprocess, signal?: AbortSignal) {
  const stop = () => killTree(p)
  if (signal?.aborted) stop()
  signal?.addEventListener('abort', stop, { once: true })
  void p.exited.then(() => signal?.removeEventListener('abort', stop))
}

/** What each agent takes when it can't be asked. The one place models are written down. */
export const KNOWN: Record<Agent, AgentInfo> = {
  claude: { id: 'claude', name: 'Claude Code', models: [{ id: 'default', name: 'Default' }, { id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }, { id: 'haiku', name: 'Haiku' }], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  codex: { id: 'codex', name: 'Codex', models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }, { id: 'gpt-6-luna', name: 'GPT-6-Luna' }], efforts: ['low', 'medium', 'high'] },
}
const NAME = /^[\w.:[\]-]+$/

/** The efforts every model takes, so any pick of the two goes together. */
const shared = (lists: string[][]) => (lists[0] ?? []).filter(e => NAME.test(e) && lists.every(l => l.includes(e)))

/** Claude Code's answer to `initialize`: the models of its own picker, less the older ones it folds away. */
export function claudeModels(answer: any): AgentInfo {
  const rows = (Array.isArray(answer?.models) ? answer.models : []).filter((m: any) => typeof m?.value === 'string' && NAME.test(m.value) && !m.overflow)
  if (!rows.length) return KNOWN.claude
  const models = rows.map((m: any) => ({ id: m.value as string, name: m.value === 'default' ? 'Default' : String(m.displayName || m.value) }))
  const efforts = shared(rows.flatMap((m: any) => (Array.isArray(m.supportedEffortLevels) ? [m.supportedEffortLevels] : [])))
  // `default` is no --model at all: whatever the person set Claude Code to.
  return { ...KNOWN.claude, models: [KNOWN.claude.models[0], ...models.filter((m: any) => m.id !== 'default')], efforts: efforts.length ? efforts : KNOWN.claude.efforts }
}

/** `codex debug models`, the person's own default first. */
export function codexModels(catalog: any, mine?: string): AgentInfo {
  const rows = (Array.isArray(catalog?.models) ? catalog.models : []).filter((m: any) => typeof m?.slug === 'string' && NAME.test(m.slug) && (m.visibility === 'list' || m.slug === mine))
  if (!rows.length) return KNOWN.codex
  rows.sort((a: any, b: any) => Number(b.slug === mine) - Number(a.slug === mine) || (a.priority ?? 0) - (b.priority ?? 0))
  const efforts = shared(rows.map((m: any) => (m.supported_reasoning_levels ?? []).map((l: any) => String(l?.effort))))
  return { ...KNOWN.codex, models: rows.map((m: any) => ({ id: m.slug, name: String(m.display_name || m.slug) })), efforts: efforts.length ? efforts : KNOWN.codex.efforts }
}

/** What a program prints, or '' when it fails or takes too long. */
async function says(cmd: string[], input = '') {
  try {
    const p = spawn(cmd, { cwd: tmpdir(), stdin: new Blob([input]), stdout: 'pipe', stderr: 'ignore', windowsHide: true, env: { ...childEnv(), ...auth(), ...codexAuth(), YAP_AGENT: '1' } })
    leash(p, AbortSignal.timeout(15_000))
    return await new Response(p.stdout).text()
  } catch {
    return ''
  }
}
const parsed = (text: string) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The agents installed here, with the models they say they have. No turn is run and nothing is spent. */
export async function findAgents(): Promise<AgentInfo[]> {
  const found = await Promise.all([
    which('claude') &&
      says(
        ['claude', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--tools', ''],
        '{"type":"control_request","request_id":"yap","request":{"subtype":"initialize"}}\n',
      ).then(out => claudeModels(out.split('\n').map(parsed).find(m => m?.type === 'control_response')?.response?.response)),
    which('codex') && says(['codex', 'debug', 'models']).then(out => codexModels(parsed(out), codexConfig().model)),
  ])
  return found.filter(a => !!a)
}

/** Asked once and kept; after half an hour the next caller gets the old answer while a new one is found. */
export function remembered(find: () => Promise<AgentInfo[]> = findAgents, now: () => number = Date.now) {
  let kept: Promise<AgentInfo[]> | undefined
  let at = 0
  return () => {
    if (!kept) (kept = find()), (at = now())
    else if (now() - at > 30 * 60_000) {
      at = now()
      void find().then(a => (kept = Promise.resolve(a)), () => {})
    }
    return kept
  }
}

/** The runner for the run's `agent`: a background session runs on whichever plan the user has. */
export class Agents implements AgentRunner {
  constructor(private by: Record<Agent, AgentRunner>) {}
  run(o: AgentRun) {
    return this.by[o.agent ?? 'claude'].run(o)
  }
}

/** The few of the person's Codex settings a chat keeps; it reads none of the file otherwise. */
function codexConfig(): { model?: string; effort?: string; sandbox: string } {
  let c: any = {}
  try {
    c = Bun.TOML.parse(readFileSync(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'), 'utf8'))
  } catch {}
  const name = (v: unknown) => (typeof v === 'string' && NAME.test(v) ? v : undefined)
  // The elevated sandbox needs a one-time setup with an administrator; the other works anywhere.
  return { model: name(c.model), effort: name(c.model_reasoning_effort), sandbox: c.windows?.sandbox === 'elevated' ? 'elevated' : 'unelevated' }
}

/**
 * The `codex exec` line for a chat turn. Pure, so the check can read it. The person's config.toml is left out, and with
 * it their MCP servers, plugins and extra folders: a chat from the web writes in its worktree and its temp folder, asks
 * nobody and reaches no network.
 */
export function codexArgs({ readOnly, model, effort, images, tmp, chat }: AgentRun, mine: ReturnType<typeof codexConfig> = { sandbox: 'unelevated' }, platform: string = process.platform) {
  const set = (k: string, v: string | boolean) => ['-c', `${k}=${v}`]
  const args = ['codex', 'exec', '--json', '--color', 'never', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--web-search', 'disabled']
  args.push('-s', readOnly ? 'read-only' : 'workspace-write', ...set('approval_policy', 'never'))
  // Without this a Windows Codex that reads no config has no sandbox to write in, and refuses every edit.
  if (platform === 'win32') args.push(...set('windows.sandbox', mine.sandbox))
  if (!readOnly) {
    args.push(...set('sandbox_workspace_write.network_access', false), ...set('sandbox_workspace_write.exclude_tmpdir_env_var', true), ...set('sandbox_workspace_write.exclude_slash_tmp', true))
    if (tmp) args.push(`--add-dir=${tmp}`)
  }
  model ??= mine.model
  effort ??= mine.effort
  if (model) args.push('-m', model)
  if (effort) args.push('--effort', effort)
  if (chat?.resume) args.push('resume')
  args.push(...(images ?? []).map(i => `--image=${i}`))
  if (chat?.resume) args.push(chat.session)
  return [...args, '-']
}

/** One line of `codex exec --json`, as what a chat shows of it. */
export function codexLine(m: any): { session?: string; text?: string; did?: string[]; failed?: string; ended?: true } {
  const i = m?.item
  if (m?.type === 'thread.started') return { session: String(m.thread_id) }
  if (m?.type === 'turn.completed') return { ended: true }
  if (m?.type === 'turn.failed' || m?.type === 'error') return { failed: String(m.error?.message ?? m.message ?? 'Codex failed') }
  if (m?.type === 'item.started' && i?.type === 'command_execution') {
    // It wraps each command in the shell's own path; a person wants the command.
    const cmd = String(i.command ?? '')
    const inner = cmd.match(/^(?:"[^"]*"|\S+)\s+(?:-NoProfile\s+)?(?:-Command|-lc|-c)\s+([\s\S]+)$/i)?.[1] ?? cmd
    return { did: [activity('Shell', { command: inner.replace(/^(['"])([\s\S]*)\1$/, '$2') }, Infinity)] }
  }
  if (m?.type !== 'item.completed') return {}
  if (i?.type === 'agent_message') return { text: String(i.text ?? '') }
  if (i?.type === 'file_change') return { did: (i.changes ?? []).map((c: any) => activity(c.kind === 'add' ? 'Write' : c.kind === 'delete' ? 'Delete' : 'Edit', { file_path: c.path }, Infinity)) }
  return {}
}

/**
 * Headless Codex: `codex exec` in the workspace sandbox, never asking. As a peer its hooks (yap setup) report under the
 * peer's id through YAP_SESSION, the way a Claude peer's do under --session-id. As a chat it keeps its session.
 */
export class CodexCli implements AgentRunner {
  async run(o: AgentRun) {
    const { cwd, prompt, signal, peer, only } = o
    // Codex has no way to drop its own tools for an MCP server's alone: a board run here would not be confined.
    if (only) throw new Error('a board chat runs on Claude Code only')
    if (o.chat) return this.chat(o, o.chat)
    const dir = mkdtempSync(join(tmpdir(), 'yap-codex-'))
    const last = join(dir, 'last.txt')
    try {
      const yap = Object.fromEntries(['YAP_HOME', 'YAP_PORT'].filter(k => process.env[k]).map(k => [k, process.env[k]!]))
      const args = ['codex', 'exec', '-s', 'workspace-write', '--skip-git-repo-check', '--ephemeral', '--color', 'never', '-o', last, '-']
      const p = spawn(args, { cwd, stdin: 'pipe', stdout: 'ignore', stderr: 'pipe', windowsHide: true, env: { ...childEnv(), ...codexAuth(), ...yap, ...(peer ? { YAP_SESSION: peer } : {}) } })
      leash(p, signal)
      p.stdin.write(prompt)
      p.stdin.end()
      const stderr = new Response(p.stderr).text()
      await p.exited
      let text = ''
      try {
        text = readFileSync(last, 'utf8').trim()
      } catch {}
      const ok = p.exitCode === 0
      // Its stderr is mostly warnings and MCP chatter; Codex's own failure is the `ERROR: ` line.
      const lines = (await stderr).trim().split(/\r?\n/)
      if (!text) text = [...new Set(lines.filter(l => l.startsWith('ERROR: ')))].join('\n') || lines.slice(-3).join('\n') || `codex exited ${p.exitCode}`
      return { ok, text }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  private async chat(o: AgentRun, chat: NonNullable<AgentRun['chat']>): Promise<{ ok: boolean; text: string }> {
    const temp = o.tmp ? { TMP: o.tmp, TEMP: o.tmp, TMPDIR: o.tmp } : {}
    const p = spawn(codexArgs(o, codexConfig()), { cwd: o.cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', windowsHide: true, env: { ...childEnv(), ...codexAuth(), ...temp, YAP_AGENT: '1' } })
    leash(p, o.signal)
    // Codex has no flag for instructions, so they lead every message: what a turn may do changes between turns.
    p.stdin.write(`${chat.system}\n\n---\n\nThe user's message:\n\n${o.prompt}`)
    p.stdin.end()
    const stderr = new Response(p.stderr).text()
    let text = ''
    let failed = ''
    let ended = false
    let rest = ''
    const decoder = new TextDecoder()
    for await (const chunk of p.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n')
      rest = lines.pop()!
      for (const l of lines.map(l => codexLine(parsed(l)))) {
        if (l.session) chat.onSession?.(l.session)
        if (l.text) (text = l.text), o.onText?.(l.text)
        for (const d of l.did ?? []) o.onActivity?.(d)
        // An `error` can be a retry that then worked: only a turn that never completed failed.
        if (l.failed) failed = l.failed
        if (l.ended) ended = true
      }
    }
    await p.exited
    if (ended && p.exitCode === 0) return { ok: true, text }
    const said = (await stderr).trim().split(/\r?\n/)
    // Stopped before Codex wrote its session down: there is nothing to resume, so this turn starts one.
    if (chat.resume && !o.signal?.aborted && said.some(l => l.includes('no rollout found'))) return this.chat({ ...o, chat: { ...chat, resume: false } }, { ...chat, resume: false })
    return { ok: false, text: failed || said.filter(l => /^error: /i.test(l)).join('\n') || said.slice(-3).join('\n') || `codex exited ${p.exitCode}` }
  }
}

/** OpenAI's own key, when Codex signs in with one rather than a ChatGPT plan. */
function codexAuth() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(openai_api_key|codex_api_key)$/i.test(k)))
}

/** Headless Claude Code. One process per run, so every run starts with a clean context. */
export class ClaudeCli implements AgentRunner {
  async run(o: AgentRun) {
    const { cwd, prompt, signal, onActivity, onText, peer, chat } = o
    // A run with named skills reads no settings file either: yap and those skills are all it loads.
    const lean = o.skills?.length && !o.only ? skillPlugins(o.skills) : null
    // Only a board run and a lean one read no settings file, so only they need the user's carried in.
    const args = claudeArgs(o, o.only || lean ? carried() : {}, lean ? [YAP_PLUGIN, ...lean.dirs] : [])
    // A board run's folder is yap's own and may not exist yet: it is where the run stands, nothing is read there.
    if (o.only) mkdirSync(cwd, { recursive: true })

    // YAP_AGENT keeps the crew out of the session registry: its hooks see it and stay quiet. A peer's hooks report,
    // so they need to find this daemon.
    const yap = peer ? Object.fromEntries(['YAP_HOME', 'YAP_PORT'].filter(k => process.env[k]).map(k => [k, process.env[k]!])) : { YAP_AGENT: '1' }
    // A board run's server is gh: a gh signed in by environment needs that environment. The run has no shell to read it.
    const gh = o.only ? Object.fromEntries(GH_ENV.filter(k => process.env[k]).map(k => [k, process.env[k]!])) : {}
    const p = spawn(args, { cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', windowsHide: true, env: { ...childEnv(), ...auth(), ...yap, ...gh } })
    leash(p, signal)
    if (lean?.tmp) void p.exited.then(() => rmSync(lean.tmp!, { recursive: true, force: true }))
    p.stdin.write(prompt)
    p.stdin.end()
    const stderr = new Response(p.stderr).text()

    let ok = false
    let text = ''
    let data: unknown
    let buf = ''
    const decoder = new TextDecoder()
    for await (const chunk of p.stdout) {
      buf += decoder.decode(chunk, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop()!
      for (const line of lines) {
        let msg: any
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (msg.type === 'assistant') {
          for (const block of msg.message?.content ?? []) {
            if (block.type === 'text') (text = block.text), onText?.(block.text)
            if (block.type !== 'tool_use') continue
            if (block.name === 'StructuredOutput') data = block.input
            else onActivity?.(activity(block.name, block.input ?? {}, chat ? Infinity : 140)) // a chat roots paths first, then cuts
          }
        } else if (msg.type === 'result') {
          ok = !msg.is_error
          if (typeof msg.result === 'string' && msg.result) text = msg.result
          data = msg.structured_output ?? data
        }
      }
    }
    await p.exited
    if (!ok && !text) text = (await stderr).trim() || `claude exited ${p.exitCode}`
    return { ok, text, data }
  }
}

/** The `claude` command line for a run. Pure, so the check can read it. */
export function claudeArgs({ readOnly, only, schema, peer, chat, model, effort, tmp }: AgentRun, settings: Record<string, unknown> = {}, plugins: string[] = []) {
  const args = ['claude', '-p', '--output-format', 'stream-json', '--verbose']
  // No human is there to answer a prompt: anything that would ask is denied.
  args.push('--permission-prompts', 'none', '--strict-mcp-config')
  // A chat keeps its session so the next message resumes it; every other run starts clean and leaves nothing.
  if (chat) args.push(chat.resume ? '--resume' : '--session-id', chat.session, '--append-system-prompt', chat.system)
  else args.push('--no-session-persistence')
  if (model && model !== 'default') args.push('--model', model)
  if (effort) args.push('--effort', effort)
  if (only) {
    // No built-in tool, only the server's. dontAsk refuses whatever is not allowed, and no settings file is read: a
    // user's defaultMode bypassPermissions or allow rules would otherwise win. Their sign-in settings come back in.
    args.push('--tools', '', '--mcp-config', JSON.stringify({ mcpServers: { [only.name]: { command: only.command, args: only.args } } }))
    args.push('--allowedTools', `mcp__${only.name}`, '--permission-mode', 'dontAsk', '--setting-sources', '')
    if (Object.keys(settings).length) args.push('--settings', JSON.stringify(settings))
  } else if (readOnly) args.push('--tools', 'Read,Grep,Glob')
  else args.push('--permission-mode', 'auto')
  // A lean run: none of the user's settings, plugins or skills, only these plugin folders (yap's, the skills asked for).
  if (plugins.length && !only) {
    args.push('--setting-sources', '', ...plugins.flatMap(d => ['--plugin-dir', d]))
    if (Object.keys(settings).length) args.push('--settings', JSON.stringify(settings))
  }
  // Attached images are outside the worktree.
  if (tmp && !only) args.push('--add-dir', tmp)
  if (schema) args.push('--json-schema', JSON.stringify(schema))
  if (peer) args.push('--session-id', peer)
  return args
}

/** This repo is yap's Claude Code plugin: a lean run loads its hooks from here, as the installed plugin would. */
const YAP_PLUGIN = resolve(import.meta.dir, '..')

/**
 * Where each named skill lives, as folders for --plugin-dir. A name is an installed plugin (`ponytail`, or one of its
 * skills, `ponytail:ponytail-review`, which loads the whole plugin and its hooks), or a skill of the user's own in
 * `~/.claude/skills`, copied into one throwaway plugin (`tmp`, removed when the run ends). Throws on a name that is
 * neither, before anything starts.
 */
export function skillPlugins(names: string[], dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')) {
  let installed: Record<string, { installPath: string }[]> = {}
  try {
    installed = JSON.parse(readFileSync(join(dir, 'plugins', 'installed_plugins.json'), 'utf8')).plugins ?? {}
  } catch {}
  const plugin = (name: string) => Object.entries(installed).find(([k]) => k.split('@')[0] === name)?.[1]?.[0]?.installPath
  const dirs = new Set<string>()
  const own: string[] = []
  for (const name of names) {
    const p = plugin(name.split(':')[0])
    if (p) dirs.add(p)
    else if (!name.includes(':') && existsSync(join(dir, 'skills', name, 'SKILL.md'))) own.push(name)
    else throw new Error(`no plugin or skill named ${name}: an installed plugin (claude plugin list), or a folder in ${join(dir, 'skills')}`)
  }
  if (!own.length) return { dirs: [...dirs] }
  const tmp = mkdtempSync(join(tmpdir(), 'yap-skills-'))
  mkdirSync(join(tmp, '.claude-plugin'))
  writeFileSync(join(tmp, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'skills', version: '0.0.0', description: "the user's skills a yap spawn was asked to load" }))
  for (const name of own) cpSync(join(dir, 'skills', name), join(tmp, 'skills', name), { recursive: true })
  return { dirs: [...dirs, tmp], tmp }
}

/**
 * What of the user's Claude Code settings a run that reads none keeps: everything but what could widen it. How they
 * sign in (apiKeyHelper, Bedrock's awsAuthRefresh, forceLoginMethod, a gateway's env), their model, stay; their
 * permissions, hooks and MCP servers do not.
 */
export function carriedFrom(s: Record<string, unknown>) {
  const WIDEN = ['permissions', 'hooks', 'enableAllProjectMcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'mcpServers', 'statusLine', 'enabledPlugins', 'extraKnownMarketplaces']
  return Object.fromEntries(Object.entries(s).filter(([k]) => !WIDEN.includes(k)))
}
function carried() {
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
    return carriedFrom(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')))
  } catch {
    return {}
  }
}

/**
 * Claude's own credentials, if it signs in with one. They reach the shell commands it runs too: Claude Code's
 * CLAUDE_CODE_SUBPROCESS_ENV_SCRUB would keep them out, but in 2.1.310 it also makes auto mode deny every write.
 */
function auth() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(anthropic_\w+|claude_code_oauth_token)$/i.test(k)))
}

function activity(tool: string, input: Record<string, unknown>, max = 140) {
  const detail = input.command ?? input.file_path ?? input.pattern ?? input.description ?? ''
  return `${tool} ${String(detail).replace(/\s+/g, ' ')}`.trim().slice(0, max)
}
