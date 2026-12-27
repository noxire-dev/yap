// What an agent says, as elements: paragraphs, lists, code, bold, links. Built node by node, so nothing it writes
// is ever read as HTML.
import { h } from './dom.js'

const INLINE = /(`+)(.+?)\1|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])/g

const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noreferrer' }, text)

function inline(text) {
  const out = []
  let from = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > from) out.push(text.slice(from, m.index))
    out.push(m[2] !== undefined ? h('code', null, m[2]) : m[3] !== undefined ? h('strong', null, inline(m[3])) : m[4] !== undefined ? link(m[5], m[4]) : link(m[6], m[6]))
    from = m.index + m[0].length
  }
  if (from < text.length) out.push(text.slice(from))
  return out
}

export function prose(text) {
  const out = []
  const lines = text.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; ) {
    const l = lines[i]
    const fence = /^\s*(```+|~~~+)/.exec(l)
    if (fence) {
      const code = []
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i])
      i++
      out.push(h('pre', { tabindex: 0 }, code.join('\n')))
      continue
    }
    if (!l.trim()) {
      i++
      continue
    }
    const head = /^#{1,6}\s+(.*)/.exec(l)
    if (head) {
      out.push(h('h4', null, inline(head[1])))
      i++
      continue
    }
    const item = /^\s*(?:[-*]|(\d+)[.)])\s+/
    if (item.test(l)) {
      const n = item.exec(l)[1]
      const items = []
      for (; i < lines.length && lines[i].trim(); i++) {
        if (item.test(lines[i])) items.push(lines[i].replace(item, ''))
        else items[items.length - 1] += ` ${lines[i].trim()}`
      }
      out.push(h(n ? 'ol' : 'ul', n && n !== '1' ? { start: n } : null, items.map(t => h('li', null, inline(t)))))
      continue
    }
    const para = []
    for (; i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s)/.test(lines[i]) && !(para.length && item.test(lines[i])); i++) para.push(lines[i])
    out.push(h('p', null, para.flatMap((t, k) => (k ? [h('br'), ...inline(t)] : inline(t)))))
  }
  return out
}

/** One line of what it says, as plain words: the marks go, what they marked stays. */
export const bare = text =>
  (text ?? '').replace(/^\s*(?:#{1,6}|[-*>]|\d+[.)])\s+/, '').replace(/\[([^\]]+)\]\(https?:[^\s)]*\)/g, '$1').replace(/(^|[\s(])\*\*(\S(?:.*?\S)?)\*\*(?=$|[\s).,:;!?…])/g, '$1$2').replace(/(^|\s)\*\*(?=\w)/g, '$1').replace(/`/g, '')
