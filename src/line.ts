// The computer's half of the line's crypto; the browser's half is in sdk/remote.ts, which another app copies whole and
// so imports nothing. The format is docs/yap.md, "The line". WebCrypto only.

/** The first two bytes of every binary frame: the version, then one of these. */
export const V = 2
export const T = {
  /** browser → computer: 02 01 | browser's nonce (32) */
  hello: 1,
  /** computer → browser: 02 02 | the hello's nonce, back (32) | computer's nonce (32) */
  welcome: 2,
  /** either way: 02 03 | AES-256-GCM(more? 1 : 0 (1 byte) | a piece of UTF-8 JSON) */
  sealed: 3,
  /** browser → computer, once: 02 04 | its ephemeral key (65) | AES-256-GCM(its name) */
  pair: 4,
  /** computer → browser, once: 02 05 | its ephemeral key (65) | AES-256-GCM(nothing) */
  paired: 5,
} as const

/** The most JSON in one frame. Cloudflare took 1 MiB in a WebSocket message until late 2025 and 32 MiB since. */
export const PIECE = 256 * 1024
/** The most one message may add up to: four images of 5 MB, in base64, and room for the rest. */
export const MOST = 32 * 1024 * 1024

type Bytes = Uint8Array<ArrayBuffer>
const enc = new TextEncoder()
export const utf8 = (s: string) => enc.encode(s) as Bytes
export const text = (b: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(b)
export const random = (n: number) => crypto.getRandomValues(new Uint8Array(n)) as Bytes
export const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url')
export const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64url')) as Bytes
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
export const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)) as Bytes
  let at = 0
  for (const p of parts) (out.set(p, at), (at += p.length))
  return out
}
export const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/** HKDF-SHA-256, 32 bytes. */
async function derive(ikm: Bytes, salt: Bytes, info: string) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) }, k, 256)) as Bytes
}
const aes = (key: Bytes) => crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
const seal = async (key: CryptoKey, iv: Bytes, aad: Bytes, data: Bytes) => new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data)) as Bytes
const open = async (key: CryptoKey, iv: Bytes, aad: Bytes, data: Bytes) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, data)) as Bytes

/** The counter as a nonce: 12 bytes, big-endian. */
const counted = (n: number) => {
  const iv = new Uint8Array(12) as Bytes
  new DataView(iv.buffer).setBigUint64(4, BigInt(n))
  return iv
}
const ZERO = counted(0)

/** Who the keys are for: a frame carried over to another browser or computer opens under none of its keys. */
export const who = (device: string, id: string) => `${device}.${id}`

/** One connection, once both nonces are known. Frames open in the order they were sealed, each once, or not at all. */
export class Session {
  private sent = 0
  private got = 0
  private pieces: Bytes[] = []
  private size = 0

  private constructor(
    private tx: CryptoKey,
    private rx: CryptoKey,
  ) {}

  /** The computer's end: seals with the key to the browser, opens with the key to the computer. */
  static async start(key: Bytes, whose: string, theirs: Bytes, ours: Bytes) {
    const salt = join(theirs, ours)
    const [down, up] = await Promise.all([derive(key, salt, `yap/2 to browser ${whose}`), derive(key, salt, `yap/2 to computer ${whose}`)])
    return new Session(await aes(down), await aes(up))
  }

  /** The frames of one message. Await it before the next: the counter is the order. */
  async seal(message: string) {
    const all = utf8(message)
    const frames: Bytes[] = []
    const head = new Uint8Array([V, T.sealed]) as Bytes
    for (let at = 0; at === 0 || at < all.length; at += PIECE) {
      const more = at + PIECE < all.length ? 1 : 0
      frames.push(join(head, await seal(this.tx, counted(this.sent++), head, join(new Uint8Array([more]), all.subarray(at, at + PIECE)))))
    }
    return frames
  }

  /** The message this frame completes, or null when there is more to come. Throws on anything but the next frame. */
  async open(frame: Bytes) {
    const plain = await open(this.rx, counted(this.got), frame.slice(0, 2), frame.subarray(2))
    this.got++
    this.pieces.push(plain.subarray(1))
    this.size += plain.length - 1
    if (this.size > MOST) throw new Error('too much in one message')
    if (plain[0]) return null
    const whole = join(...this.pieces)
    this.pieces = []
    this.size = 0
    return text(whole)
  }
}

/**
 * First contact, the computer's side. Whoever sealed `frame` holds the link's secret, and the key both ends come out
 * with also needs the ephemeral keys: neither the relay nor a link found later has it.
 */
export async function meet(secret: Bytes, whose: string, frame: Bytes) {
  const theirs = frame.slice(2, 67)
  const name = text(await open(await aes(await derive(secret, theirs, `yap/2 pair ${whose}`)), ZERO, frame.slice(0, 67), frame.subarray(67)))
  const their = await crypto.subtle.importKey('raw', theirs, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const mine = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])) as CryptoKeyPair
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey)) as Bytes
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: their }, mine.privateKey, 256)) as Bytes
  const [ikm, salt] = [join(shared, secret), join(theirs, ours)]
  const head = join(new Uint8Array([V, T.paired]), ours)
  const proof = await seal(await aes(await derive(ikm, salt, `yap/2 paired ${whose}`)), ZERO, head, new Uint8Array(0) as Bytes)
  return { name, key: await derive(ikm, salt, `yap/2 key ${whose}`), reply: join(head, proof) }
}

/** A start the browser sealed for later: `blob` is a random nonce (12) and AES-256-GCM of `{ at, until, body }`. */
export async function unhold(key: Bytes, whose: string, id: string, blob: Bytes): Promise<{ at: number; until: number; body: unknown }> {
  const k = await aes(await derive(key, new Uint8Array(0) as Bytes, `yap/2 held ${whose}`))
  return JSON.parse(text(await open(k, blob.slice(0, 12), utf8(`yap/2 held ${whose} ${id}`), blob.subarray(12))))
}
