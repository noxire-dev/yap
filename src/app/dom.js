// The page is drawn again from its data on every change; patch() makes the screen match and leaves alone what
// already does, so a field keeps its words and its cursor while agents come and go around it.

/** An element. `key` ties it to the same thing in the next drawing; `on*` are handlers; false and null leave out. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue
    if (k === 'key') el._key = v
    else if (k === 'hue') el.style.setProperty('--hue', v)
    else if (k === 'value') el.value = v
    // A handler that answers false would call off the key or the click it heard.
    else if (k.startsWith('on')) (el._on ??= {})[k] = el[k] = e => void v(e)
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false && kid !== '') el.append(kid instanceof Node ? kid : typeof kid === 'function' ? kid() : String(kid))
  return el
}

/** An element worth not making again: `make` runs only when `sig` changed. */
export function memo(key, sig, make) {
  const el = document.createElement('x-memo')
  return Object.assign(el, { _key: key, _sig: sig, _make: () => Object.assign(make(), { _key: key, _sig: sig }) })
}
/** A new element with every memo in it made. */
function whole(n) {
  if (n._make) n = n._make()
  for (const m of n.querySelectorAll?.('x-memo') ?? []) m.replaceWith(whole(m))
  return n
}

export function icon(markup, cls = '') {
  const t = document.createElement('template')
  t.innerHTML = `<svg class="${cls}" viewBox="0 0 16 16" aria-hidden="true">${markup}</svg>`
  return t.content.firstChild
}

const same = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && (a._key ?? null) === (b._key ?? null)

function update(a, b) {
  if (a.nodeType === 3) {
    if (a.data !== b.data) a.data = b.data
    return
  }
  if (a.nodeName === 'svg') {
    if (a.outerHTML !== b.outerHTML) a.replaceWith(b)
    return
  }
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name)
  for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value)
  for (const k of Object.keys({ ...a._on, ...b._on })) a[k] = b._on?.[k] ?? null
  a._on = b._on
  if (a.nodeName !== 'TEXTAREA') patch(a, [...b.childNodes])
}

/** Makes `parent` hold `next`. */
export function patch(parent, next) {
  next = next.flat(Infinity).filter(n => n != null && n !== false)
  const keep = new Set(next.map(n => n._key).filter(k => k != null))
  const keyed = new Map()
  for (const c of [...parent.childNodes]) {
    if (c._key == null) continue
    if (keep.has(c._key)) keyed.set(c._key, c)
    else c.remove()
  }
  let at = parent.firstChild
  for (let n of next) {
    const old = n._key != null ? keyed.get(n._key) : at && at._key == null ? at : null
    const kept = old && n._make && old._sig === n._sig
    if (n._make && !kept) n = n._make()
    if (kept || (old && same(old, n))) {
      if (old !== at) parent.insertBefore(old, at)
      else at = at.nextSibling
      if (!kept) {
        old._sig = n._sig
        update(old, n)
      }
    } else parent.insertBefore(whole(n), at)
  }
  while (at) {
    const gone = at
    at = at.nextSibling
    gone.remove()
  }
}

const still = matchMedia('(prefers-reduced-motion: reduce)')

/** Runs `draw`, then slides every [data-slide] that ended up elsewhere from where it was. */
export function sliding(root, draw) {
  const spots = () => new Map([...root.querySelectorAll('[data-slide]')].map(el => [el, el.getBoundingClientRect().top]))
  const before = spots()
  draw()
  if (still.matches || !before.size) return
  for (const [el, top] of spots()) {
    const was = before.get(el)
    if (was === undefined) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
    else if (Math.abs(was - top) > 1) el.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.16,1,.3,1)' })
  }
}
