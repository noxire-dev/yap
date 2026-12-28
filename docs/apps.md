# Build an app on yap

Your web page can start and follow coding agents on your users' own computers, under their own Claude or Codex sign-in.
You run a relay and serve a page. They run yap. What the page and the computer say is encrypted between the two: your
relay carries it and can't read it.

## 1. Run a relay

```sh
git clone https://github.com/noxire-dev/yap && cd yap/relay
bun install && bunx wrangler deploy
```

That is one Cloudflare Worker with a Durable Object per computer. It has no accounts and nothing to set up. Any host
that speaks [the relay's calls](yap.md#the-relay) will do. `GET /` answers `{ "protocol": "yap", "version": 2 }`, which is how yap
tells it is one.

## 2. Let people connect

In yap's window: **Settings, Connect an app**, then your relay's address and your page's. In a terminal it is the same:

```sh
yap pair https://yap-relay.example.workers.dev https://example.com/connect
```

yap asks the person on their screen, naming your relay and your page. After a yes it opens
`https://example.com/connect#pair=<code>`. Without a page they get the code to paste. It works once, for ten minutes.

Other apps they use keep working: a computer can be connected to any number of relays.

## 3. Take the code

`sdk/remote.ts` is the whole client: one file, no imports, for a browser, a Worker or Bun. Copy it in.

```ts
import { Yap } from './remote'

const RELAY = 'https://yap-relay.example.workers.dev'

// Pair on a click, never on load: a link somebody else made would connect this browser to their computer.
connectButton.onclick = async () => {
  const saved = await Yap.pair(RELAY, location.hash || codeField.value, 'Chrome on Windows')
  localStorage.yap = JSON.stringify(saved)   // it holds this browser's key: keep it here, never on your server
  history.replaceState(null, '', location.pathname)
}
```

## 4. Use it

```ts
const yap = new Yap(JSON.parse(localStorage.yap))
yap.onStatus(status => show(status))         // the line comes back by itself

const projects = await yap.call('projects')   // folders the person gave yap; names, never paths
const { thread } = await yap.call('chat', { project: projects[0].name, text: 'add a retry to fetchUser', edits: true })
yap.watch('thread', { id: thread, after: 0 }, t => draw(t.events))
```

The other calls are in [yap.md](yap.md#remote), and typed in the client.

## What your app gets, and what it doesn't

- It can start agents in the projects the person added, talk to them as the person, and read what they did there.
- It sees nothing outside those projects, and no path of the computer.
- Whoever serves your page holds that browser's key while it is open, so treat the page as you would a login page: no
  third-party scripts.
- The person sees your relay in yap's settings with every browser on it, and can disconnect it at any time. Your page then
  gets the status `revoked`: say so, and offer to connect again.
