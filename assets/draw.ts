// Draws yap's mark and writes the icons beside this file: `bun assets/draw.ts`.
// A y that is also a speech block. The word in its mouth is the state: none at rest, held while an agent works,
// rising out on a lit plate when one asks, and only an outline when yap can't be reached. Each small size has its
// own whole-pixel grid, so nothing is blurred by the clock.
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Pt = [number, number]
type State = 'app' | 'idle' | 'working' | 'asks' | 'off'
const PLATE = '#14171B', BONE = '#F8F5EF', GREEN = '#6BDD85', AMBER = '#FFB224', GREY = '#B4BAC1'

/** Left edge, arm, slot, top, mouth floor, block bottom, tail bottom, tail's slant and the word's inset, per size. */
const GRID: Record<number, { x: number; arm: number; slot: number; top: number; floor: number; bottom: number; end: number; gap: number; line: number }> = {
  16: { x: 2, arm: 4, slot: 4, top: 3, floor: 7, bottom: 10, end: 14, gap: 1, line: 1 },
  20: { x: 3, arm: 5, slot: 4, top: 4, floor: 9, bottom: 12, end: 17, gap: 1, line: 1 },
  24: { x: 3, arm: 6, slot: 6, top: 4, floor: 10, bottom: 15, end: 21, gap: 1, line: 1 },
}
const grid = (size: number) => GRID[size] ?? scaled(size)
function scaled(size: number) {
  const k = size / 16, g = GRID[16]!
  return Object.fromEntries(Object.entries(g).map(([n, v]) => [n, v * k])) as typeof g
}

function shapes(size: number, state: State) {
  const { x, arm, slot, top, floor, bottom, end, gap, line } = grid(size)
  const a = x + arm, b = a + slot, r = b + arm, drop = end - bottom
  const y: Pt[] = [[x, top], [a, top], [a, floor], [b, floor], [b, top], [r, top], [r, bottom], [r - drop, end], [r - drop - arm * 1.1, end], [r - arm * 1.1, bottom], [x, bottom]]
  const word = (t: number, h: number): Pt[] => [[a + gap, t], [b - gap, t], [b - gap, t + h], [a + gap, t + h]]
  const lift = Math.round(size / 16)
  const plate = state === 'asks' ? AMBER : PLATE
  const ink = { app: BONE, idle: BONE, working: GREEN, asks: PLATE, off: GREY }[state]
  const out: { pts: Pt[]; fill: string; hollow?: number }[] = [{ pts: y, fill: ink, ...(state === 'off' ? { hollow: line } : {}) }]
  if (state === 'app') out.push({ pts: word(top, floor - top - gap), fill: AMBER })
  if (state === 'working') out.push({ pts: word(top, floor - top - gap), fill: BONE })
  if (state === 'asks') out.push({ pts: word(lift, floor - lift - gap), fill: PLATE })
  return { plate, radius: size * 0.2, out }
}

const inside = (p: Pt[], x: number, y: number) => {
  let is = false
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i]!, [xj, yj] = p[j]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) is = !is
  }
  return is
}
const edge = (p: Pt[], x: number, y: number) =>
  Math.min(...p.map(([ax, ay], i) => {
    const [bx, by] = p[(i + 1) % p.length]!
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
    return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay))
  }))
const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))

/** RGBA, top row first, 8 by 8 samples a pixel. */
function raster(size: number, state: State) {
  const { plate, radius, out } = shapes(size, state)
  const px = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let n = 0
      const sum = [0, 0, 0]
      for (let s = 0; s < 64; s++) {
        const u = x + ((s % 8) + 0.5) / 8, v = y + ((s >> 3) + 0.5) / 8
        const cx = Math.max(radius - u, u - size + radius, 0), cy = Math.max(radius - v, v - size + radius, 0)
        if (Math.hypot(cx, cy) > radius) continue
        let c = plate
        for (const o of out) if (inside(o.pts, u, v) && (!o.hollow || edge(o.pts, u, v) < o.hollow)) c = o.fill
        rgb(c).forEach((k, i) => (sum[i]! += k))
        n++
      }
      if (n) px.set([...sum.map(k => Math.round(k / n)), Math.round((n / 64) * 255)], (y * size + x) * 4)
    }
  return px
}

const crcs = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0 })
function png(size: number, px: Uint8Array) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    let c = 0xffffffff
    for (const b of body) c = crcs[(c ^ b) & 255]! ^ (c >>> 8)
    const len = Buffer.alloc(4), crc = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(size, 0)
  head.writeUInt32BE(size, 4)
  head.set([8, 6, 0, 0, 0], 8)
  const rows = Buffer.concat(Array.from({ length: size }, (_, y) => Buffer.concat([Buffer.from([0]), px.subarray(y * size * 4, (y + 1) * size * 4)])))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
/** The bitmap form every Windows loader reads; only the 256 is a PNG. */
function bmp(size: number, px: Uint8Array) {
  const head = Buffer.alloc(40), body = Buffer.alloc(size * size * 4)
  head.writeUInt32LE(40, 0)
  head.writeInt32LE(size, 4)
  head.writeInt32LE(size * 2, 8)
  head.writeUInt16LE(1, 12)
  head.writeUInt16LE(32, 14)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      body.set([px[i + 2]!, px[i + 1]!, px[i]!, px[i + 3]!], ((size - 1 - y) * size + x) * 4)
    }
  return Buffer.concat([head, body, Buffer.alloc((Math.ceil(size / 32) * 4) * size)])
}
function ico(state: State, sizes = [16, 20, 24, 32, 48, 256]) {
  const images = sizes.map(s => (s === 256 ? png(s, raster(s, state)) : bmp(s, raster(s, state))))
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(sizes.length, 4)
  let at = head.length
  sizes.forEach((s, i) => {
    const o = 6 + i * 16
    head.set([s & 255, s & 255, 0, 0, 1, 0, 32, 0], o)
    head.writeUInt32LE(images[i]!.length, o + 8)
    head.writeUInt32LE(at, o + 12)
    at += images[i]!.length
  })
  return Buffer.concat([head, ...images])
}

const save = (name: string, data: Buffer | string) => writeFileSync(join(import.meta.dir, name), data)
const { plate, radius, out } = shapes(16, 'app')
const n = (v: number) => String(Math.round(v * 100) / 100)
save('yap.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="${radius}" fill="${plate}"/>${out.map(o => `<path d="M${o.pts.map(p => p.map(n).join(' ')).join('L')}Z" fill="${o.fill}"/>`).join('')}</svg>\n`)
save('yap.ico', ico('app'))
for (const s of ['idle', 'working', 'asks', 'off'] as const) save(`tray-${s}.ico`, ico(s))
