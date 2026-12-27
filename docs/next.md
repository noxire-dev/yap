# yap you can see, and a line you can trust

2026-12-28. A swarm. The owner's words: Rinai at feature parity with Vibe Kanban as its replacement; yap "used in more
places", "a proper update", "a small gui/tray icon rather than something ambiguous that may be running somewhere".

**The end.** yap is an app: an icon by the clock that says what it is doing, a window that shows every agent, project
and connected browser, and Quit that means quit. A browser's line to it is live, encrypted end to end, never starts
the same work twice, and keeps a start for when the machine is back. From a Rinai task a person picks Claude Code or
Codex and a model, runs the app in the task's branch, updates from base, queues the next message and opens the PR.

**Not this round.** A terminal in the page, several repositories in one workspace, agents past Claude Code and Codex,
showing the running app to a browser on another machine, macOS and Linux tray icons (the window works there), hosted
anything.

Why these: Vibe Kanban's docs and source, and T3 Code, Paseo and Happy read on 2026-12-28. What was found wrong: the
machine obeys whatever the relay sends, so whoever holds the relay runs agents on every paired machine; a lost answer
and a second click start two agents; a sleeping machine refuses a start; an open board asks 13 times a minute.

## Working here

This is the worktree `kumi-next`, branch `next`. The owner's live yap runs from `../kumi` on port 4170 with `~/.yap`:
never touch either, never restart it, never write its login entry (HKCU Run `yap`) or run a tray icon against it. Try
things with `YAP_HOME=<tmp> YAP_PORT=<yours>`. Read AGENTS.md first. No runtime dependencies, no build step.
Leave changes uncommitted; the lead commits. Your own files are yours; in a **shared file** make small additions and
read it again just before each edit. Shared: `src/server.ts`, `src/cli.ts`, `src/ports.ts`, `src/env.ts`,
`src/crew.check.ts`, `docs/yap.md`, `README.md`. New behaviour goes to a new `src/<piece>.check.ts` where it can
(add it to `check` in package.json), so four people are not in one test file. Everything a person reads: plain short
words, no jargon ("daemon", "verb", "thread" and "device" are ours, not theirs: say yap, agent, browser, computer).

## Pieces

| | Piece | Files | Port |
|---|---|---|---|
| Y1 | **The line.** One WebSocket from each browser, encrypted end to end, once-only calls, held starts, browsers listed and removed one by one | `relay/`, `src/bridge.ts`, `src/line.ts` (crypto, shared), `sdk/remote.ts`, `src/line.check.ts` | 4191, relay 8791 |
| Y2 | **The work.** Codex and models, setup command, running the app, update from base, queued message, images | `src/chat.ts`, `src/agent.ts`, `src/workspace.ts`, `src/run.ts`, `src/work.check.ts` | 4192 |
| Y3 | **The window.** Identity, the page, its API and sign-in | `src/app/`, `src/window.ts`, `assets/` | 4193 |
| Y4 | **The icon.** `yap.exe` by the clock on Windows, which owns yap's life | `tray/`, `src/tray.ts`, `src/startup.ts` | 4194 |
| R1 | **Rinai's workspace** with all of Y2, on the demo's machine | issues repo: `client/workspace.tsx`, `client/demo-work.ts`, workspace.css | |
| R2 (after Y1) | **Rinai on the new line**, several computers, held starts | issues repo: `client/machine.ts`, `client/live.ts`, `client/agents.tsx`, `client/demo.ts` | |

## Contract

### Remote calls (Y2 builds, R1 draws, Y1 carries)

Names stay `chat.*`. Unlisted fields are as today. All in `remote()`'s table; `sdk/remote.ts` types them.

- `hello` → adds `version: 2`, `name` (the computer's name), `agents: { id: 'claude' | 'codex', name, models: { id, name }[], efforts: string[] }[]`
  (only what is installed; the first model is the default), extensions `agents`, `run`, `update`, `queue`, `images`, `held`.
- `projects` → each adds `setup: string`, `dev: string`. Commands are set on the computer only. No remote call takes one.
- `chat` takes `agent?`, `model?`, `effort?`, `plan?: boolean` (first turn plans and changes nothing), `images?: { name, type, data }[]`
  (base64, 4 at most, 5 MB each, png/jpeg/webp/gif). Agent is fixed for a thread, model and effort per turn. On a busy
  thread it queues one message (a second replaces it) → `{ thread, queued: true }`; it is sent when the turn ends well,
  and stays queued after a failure or a stop. `chat.unqueue { thread }` → `{ text }`.
- `chat.read` / `chats` → each adds `agent`, `model`, `effort`, `queued: string | null`,
  `setup: 'none' | 'running' | 'done' | 'failed'`, `run: Run | null`, `behind: number` (commits base has that it lacks).
  New event kind `setup` (its text: the command, then its last lines when it failed). A failed setup does not stop the agent; it is told.
- `chat.run { thread, on }` → `Run = { state: 'starting' | 'running' | 'stopped' | 'failed', command, url: string | null, at, note: string }`.
  Runs the project's `dev` in the worktree with a free `PORT`; `url` is the first localhost URL it prints or the port once it answers.
  `chat.run.log { thread, after }` → `{ lines: { n, text }[] }`, the last 500 kept. One per thread; killed with its whole tree on stop, drop, and yap's end.
- `chat.update { thread }` → `{ state: 'updated' | 'current' | 'conflicts', files: string[] }`. Fetches, merges base. Conflicts leave the
  tree as it was, and `chat.update { thread, fix: true }` merges again and hands the conflicts to the agent as a turn. 409 while busy or uncommitted.
- `chat.open { thread, in: 'editor' | 'folder' }` opens it on that computer's own screen.

### Pushed to a browser

- `state` `{ sessions, chats }`: on subscribe and on change, at most once a second.
- `thread` `{ ...chat.read's answer with the events after the cursor }`: for a watched thread, as it happens (at most 5 a second).
- `log` `{ thread, lines }`: while its run log is watched.
  Subscribing is a call: `watch { state?: true, thread?: { id, after }, log?: { id, after } }`, `null` ends one. Chats exposes
  `on(fn: (thread: string) => void): () => void`; Y1 does the rest.

### The line (Y1)

- The pairing code is `<device>.<code>.<secret>`. The relay knows device and code. The secret (32 random bytes) is made on the
  computer and only ever in the link's fragment, or typed: the relay never sees it.
- First contact: ephemeral ECDH authenticated both ways by the secret, giving a key for this browser alone; the secret is
  then burned. WebCrypto only. Every connection: fresh nonces from both sides, a key per direction by HKDF, AES-256-GCM,
  a strictly rising counter as nonce. A bad frame closes the session. The computer runs nothing it did not decrypt.
- No plaintext calls stay: `/d/<device>/<verb>` goes. An old pairing is told to pair again.
- Every call carries an id. The computer keeps the answer of a call that changes something for 25 h, in the store, and a
  repeat gets that answer. Calls that only read are simply asked again.
- **Held:** the relay keeps an encrypted `chat` start for a computer that is away: 24 h, 20 per computer, 1 MB each. The
  browser lists and cancels its own. Delivered in order when the computer connects. Expiry is inside the encryption too.
- `sdk/remote.ts` stays one file with no imports, so another app copies it whole:

```ts
type Saved = { v: 2; relay: string; device: string; name: string; id: string; token: string; key: string }
Yap.pair(relay: string, code: string, me: string): Promise<Saved>          // me: "Chrome on Windows", shown on the computer
new Yap(saved: Saved, io?: { socket?: (url: string, protocols: string[]) => WebSocket; now?: () => number })
yap.status: 'connecting' | 'on' | 'away' | 'offline' | 'revoked'           // away: the computer is; offline: we are
yap.onStatus(fn): off
yap.call<T>(verb: string, body?: object, o?: { id?: string; timeout?: number }): Promise<T>   // YapError { status, message }
yap.watch('state', null, fn): off;  yap.watch('thread', { id, after }, fn): off;  yap.watch('log', { id, after }, fn): off  // survive reconnects
yap.hold(body: object, id?: string): Promise<{ id: string; until: number }>;  yap.held(): Promise<{ id: string; at: number; until: number }[]>;  yap.unhold(id: string): Promise<void>
yap.wake(): void   // the page came back: check the line now
yap.close(): void
```

- `Links` (Y1, `src/bridge.ts`), used by the window: `list(): { id, name, at (paired), seen, on: boolean }[]`, `remove(id)`,
  `offer(): Promise<{ link: string | null; code: string; until: number }>`, `status(): { relay, connected, name }`.

### On the computer (Y3 builds, Y4 uses)

- `GET /api/app` → `{ version, startedAt, name, line: { relay, connected }, browsers: Links.list(), agents: Agent[], projects, settings, login: boolean, tray: boolean }`.
  `Agent = { id, kind: 'chat' | 'session' | 'spawn', name, project, state: 'waiting' | 'working' | 'idle' | 'failed' | 'done', doing, task: number | null, at, asks: { id, text }[] }`,
  the ones waiting on you first. `/api/stream` already pings on change.
- `POST /api/app/ticket` (needs the token) → `{ url }`, a link that signs one browser in once, within a minute; then a
  `HttpOnly; SameSite=Strict` cookie. The page may call `/api/*` with it, same origin only. `foreign()` stays.
- `POST /api/browsers/offer`, `DELETE /api/browsers/:id`, `PATCH /api/settings`, `PATCH /api/projects/:id` (`setup`, `dev`, `gate`).
- Settings: `spawns` (3), `notify` ('all' | 'asks' | 'off', 'all'), `awake` (true: the computer does not sleep while an agent works).
- CLI: `yap app` opens the window, `yap tray` starts the icon, `yap quit` ends both. Bare `yap` stays the terminal board.
- Tray: `yap.exe tray` reads `~/.yap/token` and the stream. Icon states: idle, working, needs you, cannot reach yap. Left click opens
  the window. Menu: what is running (3 lines), Open yap, Open Rinai, Quit yap (says it when agents are working). It starts yap when it is not running and
  brings it back when it dies, and it is what runs at login, so a person sees that yap is on.

## Results

All seven pieces are built. Changes to the contract while building:

- Rinai's page is known to the computer. The relay never names it.
- The window signs its calls with a key the page keeps, not a cookie: a browser shares cookies between ports.
- Pairing a browser asks for a yes on the computer's screen.
- `stopped` is a state of its own. The window can start an agent, and cancel a code.
- Every program yap starts goes through `src/start.ts`, and no file of a project is read as yap's own settings.

Left out: the terminal in the page, several repositories in one workspace, other agents, the running app seen from
another computer, icons on Mac and Linux. Weak: images sent from Rinai are not shown in the conversation, and Codex
cannot use MCP servers or plugins in a chat.
