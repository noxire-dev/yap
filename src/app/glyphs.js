// yap's own marks, all from one block: the mouth of the y and the word in it (assets/draw.ts draws the y).
import { icon } from './dom.js'

const Y = 'M2 3h4v4h4V3h4v7l-4 4H5.6l4-4H2z'
const MOUTH = 'M2 3h4v6h4V3h4v11H2z'

/** An agent's state by shape first: empty, a word held, a word out, turned over, closed with a tick or a stop. */
const STATE = {
  idle: `<path d="${MOUTH}"/>`,
  working: `<path d="${MOUTH}"/><path class="word" d="M7 3h2v5H7z"/>`,
  waiting: `<path d="${MOUTH}"/><path class="word" d="M7 0h2v7H7z"/>`,
  failed: '<path d="M2 14h4V8h4v6h4V3H2z"/>',
  stopped: '<path fill-rule="evenodd" d="M2 3h12v11H2zM6 6.5v4h4v-4z"/>',
  done: '<path fill-rule="evenodd" d="M2 3h12v11H2zM7 11.6l5-5L10.7 5.3 7 9 5.3 7.3 4 8.6z"/>',
}
export const state = (s, cls = '') => icon(STATE[s], `state ${s} ${cls}`)

export const mark = cls => icon(`<path d="${Y}"/><path class="word" d="M7 3h2v3H7z"/>`, `mark ${cls ?? ''}`)

const ICONS = {
  now: `<path d="${MOUTH}"/><path d="M7 3h2v5H7z"/>`,
  projects: '<path d="M1 3h6l1.5 2H15v2H1zM1 8h14v5H1z"/>',
  browsers: '<path fill-rule="evenodd" d="M1 2h14v12H1zM3 7v5h10V7zM3 4v1h2V4z"/>',
  settings: '<path d="M1 4h6V2h3v2h5v2h-5v2H7V6H1zM1 11h2V9h3v2h9v2H6v2H3v-2H1z"/>',
  back: '<path d="M10 2 4 8l6 6 1.6-1.6L7.2 8l4.4-4.4z"/>',
  go: '<path d="M6 2 4.4 3.6 8.8 8l-4.4 4.4L6 14l6-6z"/>',
  folder: '<path d="M1 3h6l1.5 2H15v8H1z"/>',
  pull: '<path d="M2 1h4v4H5v6h1v4H2v-4h1V5H2zM8 3h5v8h1v4h-4v-4h1V5H8z"/>',
  stop: '<path d="M3 3h10v10H3z"/>',
  send: '<path d="M7 14V6L4 9 2.5 7.5 8 2l5.5 5.5L12 9 9 6v8z"/>',
  add: '<path d="M7 2h2v5h5v2H9v5H7V9H2V7h5z"/>',
  less: '<path d="M2 7h12v2H2z"/>',
  close: '<path d="m3.5 2 4.5 4.5L12.5 2 14 3.5 9.5 8l4.5 4.5-1.5 1.5L8 9.5 3.5 14 2 12.5 6.5 8 2 3.5z"/>',
  copy: '<path fill-rule="evenodd" d="M5 1h10v10h-3v4H1V5h4zM7 3v2h5v4h1V3z"/>',
  tick: '<path d="M6.5 13 1.5 8 3 6.5l3.5 3.5L13 3.5 14.5 5z"/>',
  out: '<path d="M8 2h6v6h-2V5.4L6.4 11 5 9.6 10.6 4H8zM2 4h4v2H4v6h6v-2h2v4H2z"/>',
}
export const glyph = (name, cls = '') => icon(ICONS[name], `glyph ${cls}`)
