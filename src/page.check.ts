// The page's own small parts (src/app), without a browser. What it looks like is seen at /app?demo=<scene>.
import assert from 'node:assert/strict'

// As much of a document as making an element takes.
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false }),
  document: { createElement: () => ({ append() {}, setAttribute() {} }) },
})
// @ts-ignore: plain JavaScript, served as it is
const { h } = await import('./app/dom.js')
// @ts-ignore
const { bare } = await import('./app/words.js')

{
  // `el.onkeydown = e => e.key === 'Enter' && send()` answers false to every other key, and a browser takes that as
  // "call it off": nothing could be typed in the window.
  let heard = 0
  const el = h('textarea', { onkeydown: (e: any) => (heard++, e.key === 'Enter') })
  assert.equal(el.onkeydown({ key: 'a' }), undefined, 'a handler never calls off what it heard by what it answers')
  assert.equal(heard, 1)
}

for (const [said, shown] of [
  ['I was told to use **27 Dec**.', 'I was told to use 27 Dec.'],
  ['Changed `src/a.ts` and **`b`**', 'Changed src/a.ts and b'],
  ['## Done: see [the log](https://example.com/x)', 'Done: see the log'],
  ['- one', 'one'],
  ['**Cut off in the mid…', 'Cut off in the mid…'],
  ['Glob src/**/*.ts, test/**/*.ts', 'Glob src/**/*.ts, test/**/*.ts'],
  ['2 * 3 * 4', '2 * 3 * 4'],
  [undefined, ''],
]) assert.equal(bare(said), shown)

console.log('page checks passed')
