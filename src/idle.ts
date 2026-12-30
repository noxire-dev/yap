import type { Panes } from './ports'
import { working } from './sessions'
import { spawn } from './start'

/** One question is held this long, then asked again: nothing on the way takes the line for dead. */
const HOLD = 230_000

/** A run that answers once and ends: `claude -p "…"`. A program that keeps talking to it (`--input-format stream-json`) is a session. A `-p` inside its prompt is the prompt's. */
export const once = (command: string) => /\s(-p|--print)(?=\s|$)/.test(command.replace(/"[^"]*\s[^"]*"/g, '""')) && !/--input-format[= ]"?stream-json/.test(command)

/** The command a process was started with; '' when there is none to be had. */
async function started(pid: number) {
  const ask = process.platform === 'win32'
    ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]
    : ['ps', '-ww', '-o', 'args=', '-p', String(pid)]
  try {
    return (await new Response(spawn(ask, { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore', windowsHide: true }).stdout).text()).trim()
  } catch {
    return ''
  }
}

/**
 * Claude Code sessions that sit idle, each with a hook of its own waiting here (`hooks/yap.sh wait`): a message ends the
 * wait, and the hook wakes its session. It works in any terminal, editor or app, with nothing typed into a window.
 */
export class Idle implements Panes {
  private open = new Map<string, (line: string | null | undefined) => void>()
  private kinds = new Map<number, Promise<boolean>>()

  constructor(private command = started, private hold_ = HOLD, private now = Date.now) {}

  /** Whether process `pid` is a session that stays: a run that ends after one answer would wait for its hook instead. */
  stays(pid: number) {
    if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(false)
    let k = this.kinds.get(pid)
    if (!k) {
      if (this.kinds.size > 500) this.kinds.clear()
      this.kinds.set(pid, (k = this.command(pid).then(c => (c || this.kinds.delete(pid), !!c && !once(c)))))
    }
    return k
  }

  /** The hook that waits for `id` need not: another one wakes it. */
  end(id: string) {
    this.open.get(id)?.(null)
  }

  /** The line to wake `id` with, once there is one. Undefined: nothing yet. Null: another hook waits for it now. */
  hold(id: string, gone?: AbortSignal) {
    this.end(id)
    return new Promise<string | null | undefined>(done => {
      const end = (line: string | null | undefined) => {
        clearTimeout(timer)
        if (this.open.get(id) === end) this.open.delete(id)
        done(line)
      }
      const timer = setTimeout(() => end(undefined), this.hold_)
      this.open.set(id, end)
      gone?.addEventListener('abort', () => end(undefined))
    })
  }

  async wake(s: { id: string; busy?: boolean; at?: number }, text: string) {
    const end = this.open.get(s.id)
    // One at work reads it at its next step.
    if (!end || working(s, this.now())) return false
    end(text)
    return true
  }
}
