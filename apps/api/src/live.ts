/**
 * Changes made on one device reach the others at once: every screen in front of somebody keeps one stream open
 * (Server-Sent Events), and each successful write tells the streams of its company to read again.
 * The stream says that something changed, never what: every device fetches it with its own rights.
 */
import type { FastifyInstance, FastifyReply } from 'fastify'
import { db } from './db.ts'

type Stream = { schema: string; device: number | null; token: string; send: (event: string, data?: unknown) => void; end: () => void }
const streams = new Set<Stream>(), waiting = new Map<string, Set<string>>()

/** Several writes within a moment become one message. `tab` is the window that wrote: it has refreshed itself already. */
export function changed(schema: string, tab = '') {
  const open = waiting.get(schema); if (open) return void open.add(tab)
  waiting.set(schema, new Set([tab]))
  setTimeout(() => { const tabs = [...waiting.get(schema)!]; waiting.delete(schema); for (const s of streams) if (s.schema === schema) s.send('changed', { tabs }) }, 120).unref()
}
/** After work the system does by itself, such as fetching exchange rates. */
export const changedAll = async () => { for (const x of new Set([...streams].map((s) => s.schema))) changed(x) }
export const online = (device: number) => [...streams].some((s) => s.device === device)
/** The device is told before its stream closes, so that it can forget the link. */
export function cut(device: number) { for (const s of streams) if (s.device === device) { s.send('unlinked'); s.end() } }
/** The list of devices changed, or one came or went. */
let telling = false
export function notifyLinks() { if (telling) return; telling = true; setTimeout(() => { telling = false; for (const s of streams) s.send('links') }, 300).unref() }

export function liveRoutes(app: FastifyInstance) {
  app.get('/api/live', { schema: { hide: true } }, async (req, reply: FastifyReply) => {
    if (!req.user) return reply.status(401).send({ error: { ar: 'يرجى تسجيل الدخول', en: 'Please sign in' } })
    reply.hijack()
    const res = reply.raw; res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' })
    const end = () => { clearInterval(beat); if (streams.delete(s) && s.device) notifyLinks(); if (!res.writableEnded) res.end() }
    const s: Stream = { schema: req.user.company.schema, device: req.device, token: req.sessionHash!, send: (event, data = {}) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }, end }
    // a beat keeps the line open and ends it when the sign-in is no longer good
    const beat = setInterval(() => void (async () => {
      const [ok] = await db`select 1 from public.sessions where token_hash = ${s.token} and expires_at > now()`
      if (!ok) { s.send('signedout'); return end() }
      if (s.device) await db`update public.device_links set last_seen = now() where id = ${s.device}`
      s.send('beat')
    })().catch(end), 25_000)
    beat.unref(); streams.add(s); if (s.device) notifyLinks(); res.on('close', end); s.send('hello')
  })
  app.addHook('onResponse', async (req, reply) => {
    if (req.user && req.method !== 'GET' && reply.statusCode < 400 && req.headers['x-rehearse'] !== '1' && !req.url.startsWith('/api/auth/') && !req.url.startsWith('/api/link')) changed(req.user.company.schema, String(req.headers['x-tab'] ?? '').slice(0, 40))
  })
  app.addHook('preClose', async () => { for (const s of [...streams]) s.end() })
}
