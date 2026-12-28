// yap's mark and the window's few icons, drawn with one 1.5 line.
import { icon } from './dom.js'

export const mark = cls => icon(`<path d="M2 3h4v4h4V3h4v7l-4 4H5.6l4-4H2z"/><path class="word" d="M7 3h2v3H7z"/>`, `mark ${cls ?? ''}`)

const ICONS = {
  settings: '<path d="M2 5h5M11 5h3M2 11h3M9 11h5"/><circle cx="9" cy="5" r="1.9"/><circle cx="7" cy="11" r="1.9"/>',
  back: '<path d="M9.5 3.5 5 8l4.5 4.5"/>',
  go: '<path d="M6.5 4 10.5 8l-4 4"/>',
  folder: '<path d="M2 11.8V4.2c0-.7.5-1.2 1.2-1.2h2.7l1.6 1.8h5.3c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z"/>',
  pull: '<circle cx="4.5" cy="3.8" r="1.6"/><circle cx="4.5" cy="12.2" r="1.6"/><circle cx="11.5" cy="12.2" r="1.6"/><path d="M4.5 5.4v5.2M11.5 10.6V6.3c0-1.2-.8-2-2-2H7.8"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.6"/>',
  send: '<path d="M8 13V3.5M3.8 7.6 8 3.4l4.2 4.2"/>',
  add: '<path d="M8 3v10M3 8h10"/>',
  less: '<path d="M3 8h10"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  tick: '<path d="m3.5 8.5 3 3 6-7"/>',
}
export const glyph = (name, cls = '') => icon(ICONS[name], `glyph ${cls}`)
