import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export const newSecret = () => [...randomBytes(32)].map((b) => A[b & 31]).join('')
const decode = (s: string) => { let bits = ''; for (const c of s) bits += A.indexOf(c).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))) }

/** The code of authenticator apps (RFC 6238): six digits that change every 30 seconds. */
export function codeAt(secret: string, step: number) {
  const at = Buffer.alloc(8); at.writeBigUInt64BE(BigInt(step))
  const h = createHmac('sha1', decode(secret)).update(at).digest(), o = h[19]! & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
/** The time step a code belongs to, allowing for a clock that is half a minute off; null when wrong or already used. */
export function matchStep(secret: string, code: string, after: number, now = Date.now()): number | null {
  const at = Math.floor(now / 30000)
  for (const s of [at, at - 1, at + 1]) if (s > after && code.length === 6 && timingSafeEqual(Buffer.from(codeAt(secret, s)), Buffer.from(code.padEnd(6).slice(0, 6)))) return s
  return null
}
