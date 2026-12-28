// yap's mark and the window's few icons, drawn with one 1.5 line.
import { icon } from './dom.js'

export const mark = cls => icon(`<path d="M2 3h4v4h4V3h4v7l-4 4H5.6l4-4H2z"/><path class="word" d="M7 3h2v3H7z"/>`, `mark ${cls ?? ''}`)

const ICONS = {
  settings: '<path d="M2 5h5M11 5h3M2 11h3M9 11h5"/><circle cx="9" cy="5" r="1.9"/><circle cx="7" cy="11" r="1.9"/>',
  back: '<path d="M9.5 3.5 5 8l4.5 4.5"/>',
  go: '<path d="M6.5 4 10.5 8l-4 4"/>',
  folder: '<path d="M2 11.8V4.2c0-.7.5-1.2 1.2-1.2h2.7l1.6 1.8h5.3c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z"/>',
  add: '<path d="M8 3v10M3 8h10"/>',
  less: '<path d="M3 8h10"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
}
export const glyph = (name, cls = '') => icon(ICONS[name], `glyph ${cls}`)
