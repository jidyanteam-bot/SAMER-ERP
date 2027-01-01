import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { hostname, networkInterfaces } from 'node:os'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { can, fail, one, route, zId } from '../core.ts'
import { db, type Row, type Tx } from '../db.ts'
import { PHONE_APP } from './admin.ts'
import { LinkError, join, readInvite, type Link } from '../linkclient.ts'
import { cut, notifyLinks, online } from '../live.ts'

const digest = (t: string) => createHash('sha256').update(t).digest('hex'), FOREVER = 10 * 365 * 86400
const local = (r: FastifyRequest) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(r.ip) && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(r.headers.host ?? '')
declare module 'fastify' { interface FastifyRequest { device: number | null; sessionHash: string | null } }

/** Who this system is, whatever its address: made once and kept. */
export async function hostId(sql: Tx = db as unknown as Tx): Promise<string> {
  const read = async () => (await sql`select value->>'id' as id from public.settings where key = 'link_host'`)[0]?.id as string | undefined, known = await read(); if (known) return known
  await sql`insert into public.settings (key, value) values ('link_host', ${sql.json({ id: randomBytes(12).toString('base64url') })}) on conflict (key) do nothing`
  return (await read())!
}
const extra = async (sql: Tx) => (await sql`select value #>> '{}' as v from public.settings where key = 'link_address'`)[0]?.v as string | undefined
const companyName = async (sql: Tx) => (await sql`select value->>'name' as name from public.settings where key = 'company'`)[0]?.name || 'SAMER ERP'

/** Addresses on the local network, real cards before those of virtual machines and tunnels. */
const lan = () => process.env.SHOW_LAN !== 'true' ? [] : Object.entries(networkInterfaces()).flatMap(([n, l]) => (l ?? []).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => ({ a: a.address, far: /virtual|vethernet|vmware|vbox|docker|wsl|hyper-v|tailscale|zerotier|bluetooth|^br-|^veth/i.test(n) ? 1 : 0 })))
  .sort((x, y) => x.far - y.far).map((x) => `http://${x.a}:${process.env.PORT}`)
const zAddress = z.string().trim().max(200).transform((v, c) => { if (!v) return ''; try { const u = new URL(v.includes('://') ? v : `http://${v}`); if (/^https?:$/.test(u.protocol) && u.hostname && !u.username) return u.origin } catch { /* below */ } c.addIssue({ code: 'custom', message: 'not a valid address' }); return z.NEVER })

/** The launcher of the desktop edition listens for these; elsewhere there is nobody to ask. */
const launcher = () => (process.env.LAUNCHER === '1' && process.send ? process.send.bind(process) : null)
export const deviceOf = async (key?: string): Promise<Row | undefined> => (key ? (await db`select * from public.device_links where key_hash = ${digest(key)}`)[0] : undefined)
const keep = (reply: FastifyReply, name: string, value: string) => reply.setCookie(name, value, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/', maxAge: FOREVER })

export function linkRoutes(app: FastifyInstance) {
  const tag = 'Linked devices', limit = (max: number) => ({ rateLimit: { max: Number(process.env.LINK_RATE_LIMIT ?? max), timeWindow: '1 minute' } }), admin = (c: { user: any }) => can(c.user, 'admin:write') && c.user.company.id === 1

  // ── what a device that is not signed in may ask ──
  app.get('/api/link/host', { schema: { hide: true }, config: limit(60) }, async () => ({ host: await hostId() }))
  app.get('/api/link/proof', { schema: { hide: true, querystring: z.object({ device: zId, nonce: z.string().min(16).max(100) }) }, config: limit(120) }, async (req) => {
    const { device, nonce } = req.query as { device: number; nonce: string }, [d] = await db`select key_hash, ended_at from public.device_links where id = ${device}`
    return d ? { ended: !!d.ended_at, proof: createHmac('sha256', d.key_hash).update(`${nonce}:${d.ended_at ? 1 : 0}`).digest('hex') } : { ended: null }
  })
  app.post('/api/link/join', { schema: { hide: true, body: z.object({ token: z.string().max(200), name: z.string().trim().min(1).max(100), kind: z.enum(['phone', 'computer', 'browser']) }) }, config: limit(20) }, async (req, reply) => {
    const b = req.body as Row, key = randomBytes(32).toString('base64url'), old = b.kind === 'browser' ? await deviceOf(req.cookies.dev) : undefined
    const r = await db.begin(async (sql) => {
      const [i] = await sql`update public.link_invites i set uses_left = uses_left - 1 from public.users u where i.token_hash = ${digest(b.token)} and i.uses_left > 0 and i.expires_at > now() and u.id = i.user_id and u.active returning i.*`
      if (!i) fail('انتهت صلاحية الرمز أو استُخدم. اعرض رمزاً جديداً على الكمبيوتر الرئيسي.', 'This code has expired or was used. Show a new one on the main computer.', 410)
      if (old) await sql`update public.device_links set ended_at = now(), ended_by = 'device' where id = ${old.id} and ended_at is null` // the same browser, linked again
      return (await sql`insert into public.device_links ${sql({ key_hash: digest(key), user_id: i!.user_id, company_id: i!.company_id, name: b.name, kind: b.kind, created_by: i!.created_by, last_ip: req.ip })} returning id`)[0]!
    })
    notifyLinks()
    if (b.kind === 'browser') { keep(reply, 'dev', key); return { device: r.id, name: await companyName(db as unknown as Tx) } } // a page never holds the key itself
    return { device: r.id, key, name: await companyName(db as unknown as Tx) }
  })
  /** What this device is: linked or not, and to whom. */
  app.get('/api/link/me', { schema: { hide: true } }, async (req, reply) => {
    const d = await deviceOf(req.cookies.dev), at = launcher() && local(req)
    if (d?.ended_at) { reply.header('x-link', 'ended'); reply.clearCookie('dev', { path: '/' }) }
    if (!d || d.ended_at) return { linked: false, ended: !!d, can_link: !!at, host: at && !process.env.DEMO ? await hostId() : null }
    const [u] = await db`select name, active from public.users where id = ${d.user_id}`
    return { linked: true, id: d.id, kind: d.kind, name: d.name, user: u!.active ? u!.name : null, company: await companyName(db as unknown as Tx), host: await hostId() }
  })
  /** The key of a linked device stands for the sign-in of its user. */
  app.post('/api/link/enter', { schema: { hide: true }, config: limit(30) }, async (req, reply) => {
    const d = await deviceOf(req.cookies.dev); if (!d || d.ended_at) fail('هذا الجهاز غير مرتبط', 'This device is not linked', 401)
    const [u] = await db`select id from public.users where id = ${d!.user_id} and active`; if (!u) fail('حساب هذا الجهاز موقوف', 'The account of this device is switched off', 403)
    const token = randomBytes(32).toString('base64url')
    await db`insert into public.sessions (token_hash, user_id, expires_at, company_id, device_id) select ${digest(token)}, ${u!.id}, now() + interval '10 years', c.id, ${d!.id} from public.companies c where c.id = ${d!.company_id}`
    await db`update public.device_links set last_seen = now(), last_ip = ${req.ip} where id = ${d!.id}`
    keep(reply, 'sid', token); return { ok: true }
  })
  const finish = async (sql: Tx, id: number, by: 'host' | 'device') => { await sql`update public.device_links set ended_at = now(), ended_by = ${by} where id = ${id} and ended_at is null`; await sql`delete from public.sessions where device_id = ${id}` }
  app.post('/api/link/leave', { schema: { hide: true } }, async (req, reply) => {
    const d = await deviceOf(req.cookies.dev); if (!d) fail('هذا الجهاز غير مرتبط', 'This device is not linked', 401)
    await finish(db as unknown as Tx, d!.id, 'device'); cut(d!.id); notifyLinks()
    reply.header('x-link', 'ended'); reply.clearCookie('dev', { path: '/' }); reply.clearCookie('sid', { path: '/' }); return { ok: true }
  })

  // ── the main computer ──
  route(app, { method: 'GET', url: '/link/devices', perm: null, tag, summary: 'Devices linked to your account; an administrator sees all' }, async (c) => {
    const { sql, user } = c, all = admin(c), rows = await sql`select d.id, d.name, d.kind, d.created_at, d.last_seen, d.last_ip, d.ended_at, d.ended_by, d.user_id, u.name as user_name from public.device_links d join public.users u on u.id = d.user_id where (${all} or d.user_id = ${user.home_id}) and (d.ended_at is null or d.ended_at > now() - interval '30 days') order by d.ended_at is not null, d.id desc limit 300`
    return { rows: rows.map((d) => ({ ...d, online: !d.ended_at && online(d.id) })), addresses: lan(), extra: (await extra(sql)) ?? '', admin: all, home_id: user.home_id, users: all ? await sql`select id, name, username from public.users where active order by name` : [], state: process.env.DB_SOCKET ? 'phone' : process.env.DEMO ? 'demo' : process.env.SHOW_LAN === 'false' ? 'closed' : 'open', can_open: !!launcher(), phone_app: existsSync(PHONE_APP) }
  })
  route(app, { method: 'POST', url: '/link/invite', perm: null, tag, summary: 'What the QR code carries', body: z.object({ user_id: zId.nullish(), minutes: z.number().int().min(2).max(10080).default(5), uses: z.number().int().min(1).max(50).default(1), origin: z.string().max(200).nullish() }) }, async (c) => {
    const { sql, user, body: b } = c, who = b.user_id ?? user.home_id
    if (who !== user.home_id && !admin(c)) fail('ربط أجهزة الآخرين للمدير فقط', 'Only an administrator links devices for others', 403)
    await one(sql, sql`select 1 from public.users where id = ${who} and active`)
    const more = await extra(sql), here = zAddress.safeParse(b.origin ?? ''), mine = here.success && here.data && !/^https?:\/\/(localhost|127\.)/.test(here.data) ? [here.data] : []
    const list = [...new Set([...mine, ...lan(), ...(more ? [more] : [])])].slice(0, 5) as string[]
    if (!list.length) fail('هذا الكمبيوتر لا يقبل الاتصال من الشبكة. اسمح بذلك أولاً.', 'This computer does not accept connections from the network. Allow it first.')
    const token = randomBytes(24).toString('base64url')
    await sql`delete from public.link_invites where expires_at < now()`
    const expires = (await sql`insert into public.link_invites ${sql({ token_hash: digest(token), user_id: who, company_id: who === user.home_id ? user.company.id : 1, created_by: user.home_id, uses_left: b.uses, expires_at: new Date(Date.now() + b.minutes * 60_000) })} returning expires_at`)[0]!.expires_at
    const q = new URLSearchParams({ t: token, h: await hostId(sql), n: [...(await companyName(sql))].slice(0, 24).join('').replace(/\s*\([^)]*$/, '') }); if (list.length > 1) q.set('a', list.slice(1).join(','))
    return { link: `${list[0]}/link#${q}`, expires_at: expires }
  })
  route(app, { method: 'POST', url: '/link/devices/:id/unlink', perm: null, tag, summary: 'End the link of a device' }, async (c) => {
    const d = await one(c.sql, c.sql`select * from public.device_links where id = ${c.id} and ended_at is null`)
    if (d.user_id !== c.user.home_id && !admin(c)) fail('ليس جهازك', 'Not your device', 403)
    await finish(c.sql, d.id, 'host'); setTimeout(() => { cut(d.id); notifyLinks() }, 30) // after the transaction is through
  })
  route(app, { method: 'PUT', url: '/link/settings', perm: 'admin:write', tag, summary: 'A further address of this computer, such as one for use outside the office', body: z.object({ address: zAddress }) }, async (c) => {
    if (!admin(c)) fail('من الشركة الأولى فقط', 'From the first company only', 403)
    await c.sql`insert into public.settings (key, value) values ('link_address', ${c.sql.json(c.body.address)}) on conflict (key) do update set value = excluded.value`
  })

  // ── this computer as the other side; works at the computer itself, also before anyone signs in ──
  app.post('/api/link/adopt', { schema: { hide: true, body: z.object({ link: z.string().max(4000) }) }, config: limit(20) }, async (req) => {
    const send = launcher(); if (!send || !local(req)) fail('هذا متاح في نسخة الكمبيوتر وعلى الجهاز نفسه فقط', 'Only in the desktop edition, at the computer itself', 403)
    const i = readInvite((req.body as Row).link); if (!i) fail('هذا ليس رابط ربط صحيحاً من SAMER ERP', 'This is not a valid SAMER ERP link')
    if (i!.host === (await hostId())) fail('هذا رمز هذا الكمبيوتر نفسه. افتح الرمز على الكمبيوتر الرئيسي وأدخله هنا.', 'This is the code of this very computer. Show the code on the main one and enter it here.')
    const l: Link = await join(i!, { name: hostname().slice(0, 100), kind: 'computer' }).catch((e) => (e instanceof LinkError ? fail(e.ar, e.message) : Promise.reject(e)))
    setTimeout(() => send!({ linked: l }), 300) // the answer goes out first: the launcher then stops this server
    return { ok: true, name: l.name }
  })
  app.post('/api/link/open-network', { schema: { hide: true } }, async (req) => {
    const send = launcher(); if (!send || !local(req)) fail('هذا متاح في نسخة الكمبيوتر وعلى الجهاز نفسه فقط', 'Only in the desktop edition, at the computer itself', 403)
    if (!req.user || !can(req.user, 'admin:write')) fail('للمدير فقط', 'For an administrator only', 403)
    setTimeout(() => send!({ network: true }), 300); return { ok: true }
  })
}
