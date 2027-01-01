/**
 * The other side of a link: what a linked computer does. It keeps no copy of the data. A small relay on this computer
 * passes everything to the main one, so there is one set of books and every change is seen everywhere at once.
 * Used by the desktop launcher; needs nothing but Node.js.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, request as plain, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { request as secure } from 'node:https'
import { networkInterfaces } from 'node:os'

export type Invite = { addresses: string[]; token: string; host: string; name: string }
export type Link = { addresses: string[]; device: number; key: string; host: string; name: string }
export class LinkError extends Error { ar: string; constructor(ar: string, en: string) { super(en); this.ar = ar } }

const isAddress = (s: string) => { try { const u = new URL(s); return /^https?:$/.test(u.protocol) && !!u.hostname && !u.username && u.origin === s } catch { return false } }
/** An invitation as text: http://192.168.1.5:3939/link#t=…&h=…&a=…&n=… It may sit inside a longer message. */
export function readInvite(text: string): Invite | null {
  const m = /(https?:\/\/[^\s/#]+)\/link#(\S+)/.exec(text); if (!m) return null
  const q = new URLSearchParams(m[2]), token = q.get('t') ?? '', host = q.get('h') ?? '', addresses = [...new Set([m[1]!, ...(q.get('a') ?? '').split(',').filter(Boolean)])].filter(isAddress).slice(0, 8)
  return /^[\w-]{20,100}$/.test(token) && /^[\w-]{8,60}$/.test(host) && addresses.length ? { addresses, token, host, name: (q.get('n') ?? '').slice(0, 100) } : null
}
export const proofOf = (key: string, nonce: string, ended: boolean) => createHmac('sha256', createHash('sha256').update(key).digest('hex')).update(`${nonce}:${ended ? 1 : 0}`).digest('hex')

const caller = (u: URL) => (u.protocol === 'https:' ? secure : plain)
/** One short question; redirects are not followed, and a long answer is cut off. */
const ask = (url: string, ms: number, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<{ ok: boolean; body: any }>((ok, no) => {
  const u = new URL(url), q = caller(u)(u, { method: o.method ?? 'GET', headers: { ...o.headers, ...(o.body !== undefined && { 'content-length': String(Buffer.byteLength(o.body)) }) }, agent: false }, (r) => {
    let text = ''; r.setEncoding('utf8').on('data', (d) => { text += d; if (text.length > 65_536) q.destroy(new Error('too long')) }).on('error', no).on('end', () => { clearTimeout(timer); let body = null; try { body = JSON.parse(text) } catch { /* not ours */ } ok({ ok: r.statusCode! >= 200 && r.statusCode! < 300, body }) })
  }), timer = setTimeout(() => q.destroy(new Error('timeout')), ms)
  q.on('error', (e) => { clearTimeout(timer); no(e) }); q.end(o.body)
})

/** Uses the invitation at the first address that answers as the right system. */
export async function join(i: Invite, me: { name: string; kind: 'computer' | 'phone' }): Promise<Link> {
  for (const a of i.addresses) {
    const who = await ask(`${a}/api/link/host`, 4000).catch(() => null)
    if (who?.body?.host !== i.host) continue
    const r = await ask(`${a}/api/link/join`, 10_000, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: i.token, ...me }) })
    if (!r.ok) throw new LinkError(r.body?.error?.ar ?? 'رُفض الربط', r.body?.error?.en ?? 'The link was refused')
    return { addresses: [a, ...i.addresses.filter((x) => x !== a)], device: r.body.device, key: r.body.key, host: i.host, name: r.body.name || i.name }
  }
  throw new LinkError('تعذر الوصول إلى الكمبيوتر الرئيسي. تأكد أنه يعمل، وأن الجهازين على الشبكة نفسها، وأن الاتصال من الشبكة مسموح فيه.', 'Cannot reach the main computer. Check that it is on, that both are on the same network, and that it allows connections from the network.')
}

/** Is this really the system the link was made with? Only that one knows the fingerprint of the key; the key itself is not sent. */
async function check(address: string, l: Link, ms: number): Promise<'ok' | 'ended' | null> {
  const nonce = randomBytes(16).toString('hex'), r = await ask(`${address}/api/link/proof?device=${l.device}&nonce=${nonce}`, ms).catch(() => null), b = r?.body
  if (!r?.ok || typeof b?.proof !== 'string') return null
  const a = Buffer.from(b.proof), want = Buffer.from(proofOf(l.key, nonce, b.ended === true))
  return a.length === want.length && timingSafeEqual(a, want) ? (b.ended ? 'ended' : 'ok') : null
}
/** The router may give the main computer another address; then it is looked for on the networks this one is part of. */
const nearby = (l: Link) => {
  const ports = [...new Set(l.addresses.filter((a) => a.startsWith('http:')).map((a) => new URL(a).port || '80'))], out: string[] = []
  for (const n of Object.values(networkInterfaces()).flat()) if (n && n.family === 'IPv4' && !n.internal) { const base = n.address.split('.').slice(0, 3).join('.'); for (const p of ports) for (let i = 1; i < 255; i++) out.push(`http://${base}.${i}:${p}`) }
  return [...new Set(out)]
}
export async function find(l: Link, wide = true): Promise<{ address: string } | 'ended' | null> {
  const first = await Promise.all(l.addresses.map(async (a) => [a, await check(a, l, 3000)] as const)), hit = first.find(([, r]) => r)
  if (hit) return hit[1] === 'ended' ? 'ended' : { address: hit[0] }
  if (!wide) return null
  const all = nearby(l)
  for (let i = 0; i < all.length; i += 64) { const got = (await Promise.all(all.slice(i, i + 64).map(async (a) => [a, await check(a, l, 1200)] as const))).find(([, r]) => r); if (got) return got[1] === 'ended' ? 'ended' : { address: got[0] } }
  return null
}

const AWAY = (name: string) => `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>SAMER ERP</title>
<style>body{font:16px/1.7 'IBM Plex Sans Arabic','Segoe UI',Tahoma,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#12284c;color:#14233d}main{background:#fff;border-radius:28px 8px;padding:32px;max-width:30rem;margin:16px}h1{font-size:1.3rem;margin:0 0 .5rem}p{margin:.5rem 0;color:#55647d}button{font:inherit;padding:.6rem 1.1rem;border-radius:16px 6px;border:1px solid #8593aa;background:#fff;color:#2b559c;cursor:pointer;margin-top:1rem}</style>
<main><h1>الكمبيوتر الرئيسي غير متاح الآن</h1><p>هذا الكمبيوتر مرتبط بـ <b>${name.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</b>. تأكد أنه يعمل وعلى الشبكة نفسها. ستفتح الصفحة وحدها حين يعود.</p><p dir="ltr" lang="en">The main computer cannot be reached. Check that it is on and on the same network. This page opens by itself when it is back.</p>
<button id="b">إلغاء الربط والعمل ببيانات هذا الكمبيوتر · Unlink</button></main>
<script>// an answer that is not JSON comes from this computer's own system: the link is over
setInterval(()=>fetch('/_link/state').then(async r=>{if(r.ok&&(!String(r.headers.get('content-type')).includes('json')||(await r.json()).reachable))location.assign('/')}).catch(()=>{}),3000)
b.onclick=()=>{if(confirm('إلغاء الربط بالكمبيوتر الرئيسي؟\\nUnlink from the main computer?'))fetch('/_link/leave',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(()=>{b.disabled=true;b.textContent='…'})}</script>`

/** Answers on this computer only and passes everything on. `onEnd` runs once, when either side has ended the link. */
export async function relay(l: Link, port: number, o: { onEnd: () => void; onMoved?: (l: Link) => void; say?: (m: string) => void }): Promise<{ server: Server; port: number; stop: () => Promise<void> }> {
  let at: string | null = null, looking: Promise<void> | null = null, next = 0, over = false
  const end = () => { if (!over) { over = true; o.onEnd() } }
  const look = (): Promise<void> => (looking ??= (async () => {
    const r = await find(l, Date.now() >= next)
    if (r === 'ended') { o.say?.('the main computer ended the link'); return end() }
    if (!r && Date.now() >= next) next = Date.now() + 60_000 // a search of the whole network, at most once a minute
    if (r && r.address !== l.addresses[0]) { l.addresses = [r.address, ...l.addresses.filter((x) => x !== r.address)].slice(0, 8); o.onMoved?.(l) }
    at = r ? r.address : null
  })().catch(() => { at = null }).finally(() => { looking = null }))
  const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
  const away = (req: IncomingMessage, res: ServerResponse) => {
    if (res.headersSent) return void res.destroy()
    if (req.method === 'GET' && String(req.headers.accept).includes('text/html')) { res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return void res.end(AWAY(l.name)) }
    json(res, 502, { error: { ar: 'الكمبيوتر الرئيسي غير متاح الآن', en: 'The main computer cannot be reached now' } })
  }
  const pass = (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(at!), headers = { ...req.headers, host: u.host }; delete headers.connection
    // the key goes along only where the link is the subject; pages and other sites never see it
    const mine = [...String(req.headers.cookie ?? '').split(/;\s*/).filter((c) => c && !c.startsWith('dev=')), ...(/^\/api\/(link|auth)\//.test(req.url!) ? [`dev=${l.key}`] : [])]
    if (mine.length) headers.cookie = mine.join('; '); else delete headers.cookie
    const out = caller(u)({ protocol: u.protocol, hostname: u.hostname, port: u.port, method: req.method, path: req.url, headers }, (r) => {
      const h = { ...r.headers }; delete h.connection
      if (h['set-cookie']) h['set-cookie'] = h['set-cookie'].filter((c) => !c.startsWith('dev=')).map((c) => c.replace(/;\s*secure/i, ''))
      res.writeHead(r.statusCode!, h); res.flushHeaders(); r.pipe(res); r.on('error', () => res.destroy())
      if (r.headers['x-link'] === 'ended') r.on('end', () => setTimeout(() => void look(), 50)) // believed only with proof
    })
    out.on('error', () => { at = null; away(req, res) }); res.on('close', () => out.destroy()); req.pipe(out)
  }
  const server = createServer((req, res) => void (async () => {
    // other names for this computer are refused: a web page elsewhere must not reach the system through its own domain
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return json(res, 403, { error: { ar: 'غير مسموح', en: 'Not allowed' } })
    if (req.url === '/_link/leave' && req.method === 'POST') {
      if (!String(req.headers['content-type']).startsWith('application/json')) return json(res, 415, {})
      if (at) await ask(`${at}/api/link/leave`, 5000, { method: 'POST', headers: { 'content-type': 'application/json', cookie: `dev=${l.key}` }, body: '{}' }).catch(() => null)
      json(res, 200, { ok: true }); return void setTimeout(end, 50)
    }
    if (!at) await look()
    if (req.url === '/_link/state') return json(res, 200, { linked: true, reachable: !!at, name: l.name })
    if (req.url === '/api/health') return json(res, 200, { ok: true }) // about this program, not about the other computer
    if (at) pass(req, res); else away(req, res)
  })().catch(() => away(req, res)))
  await new Promise<void>((ok, no) => server.once('error', no).listen(port, '127.0.0.1', ok))
  void look()
  return { server, port: (server.address() as { port: number }).port, stop: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections() }) }
}
