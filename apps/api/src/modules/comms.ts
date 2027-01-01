import type { FastifyInstance } from 'fastify'
import nodemailer from 'nodemailer'
import { z } from 'zod'
import { D, can, fail, list, need, notFound, one, route, setting, transact, zId, zList, type Ctx } from '../core.ts'
import { companySchemas, db, type Row, type Tx } from '../db.ts'

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

// ───────────── Notifications ─────────────
/** Tells a user, or everyone who holds a permission, that something needs them; also by e-mail when that is switched on. */
export async function notify({ sql, user }: Ctx, n: { perm?: string; users?: number[]; ar: string; en: string; link?: string }) {
  const to = await sql`select u.id, u.email from users u join roles r on r.id = u.role_id where u.active and u.id is distinct from ${user.id} and ${n.users ? sql`u.id = any(${n.users})` : sql`r.permissions && ${['*', n.perm!]}`}`
  if (!to.length) return
  await sql`insert into notifications ${sql(to.map((u) => ({ user_id: u.id, ar: n.ar, en: n.en, link: n.link ?? null })))}`
  if ((await setting(sql, 'email_notifications')) && (await setting(sql, 'smtp'))?.host)
    for (const u of to) await queueMail({ sql, user }, u.email, `SAMER ERP — ${n.ar}`, `<p dir="rtl">${esc(n.ar)}</p><p dir="ltr">${esc(n.en)}</p>`)
}

// ───────────── E-mail ─────────────
type File = { name: string; type: string; content: string }
async function queueMail({ sql, user }: Ctx, recipient: string, subject: string, html: string, files: File[] = []) {
  return (await sql`insert into emails ${sql({ recipient, subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 300), html, files: sql.json(files) as any, created_by: user.id })} returning id, recipient, status`)[0]!
}
async function transport(sql: Tx) {
  const s = await setting(sql, 'smtp')
  if (!s?.host) fail('أدخل إعدادات خادم البريد أولاً', 'Set up the mail server first')
  const [p] = await sql`select value from secrets where key = 'smtp_password'`
  return { from: s.from || s.user, mail: nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, requireTLS: !s.secure && s.port === 587, ...(s.user && { auth: { user: s.user, pass: p?.value ?? '' } }), connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, disableFileAccess: true, disableUrlAccess: true }) }
}

/** Sends what is waiting in the outbox. Several servers may run this at once; each message is taken by one of them. */
export async function deliverMail(): Promise<number> {
  let sent = 0
  for (const schema of await companySchemas()) for (;;) {
    // claimed for ten minutes in its own transaction, so a slow mail server never holds a database lock
    const m = await db.begin(async (sql) => {
      await sql`select set_config('search_path', ${schema}, true)`
      return (await sql`update emails set attempts = attempts + 1, next_at = now() + interval '10 minutes' where id = (select id from emails where status = 'queued' and next_at <= now() order by id limit 1 for update skip locked) returning *`)[0]
    })
    if (!m) break
    let error: string | null = null
    try {
      const { from, mail } = await db.begin(async (sql) => { await sql`select set_config('search_path', ${schema}, true)`; return transport(sql as unknown as Tx) })
      await mail.sendMail({ from, to: m.recipient, subject: m.subject, html: m.html, attachments: (m.files as File[]).map((f) => ({ filename: f.name, contentType: f.type, content: f.content })) })
      sent++
    } catch (e: any) { error = String(e?.message ?? e).slice(0, 500) }
    await db.begin(async (sql) => {
      await sql`select set_config('search_path', ${schema}, true)`
      await sql`update emails set ${sql({ error, status: error ? (m.attempts >= 5 ? 'failed' : 'queued') : 'sent' })}, sent_at = ${error ? null : sql`now()`}, next_at = now() + ${m.attempts * 5} * interval '1 minute' where id = ${m.id}`
    })
  }
  return sent
}
export function startMailer(log: (e: unknown) => void) {
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try { await deliverMail() } catch (e) { log(e) } finally { busy = false }
  }, 15000)
  return () => clearInterval(timer)
}

async function invoiceMail({ sql }: Ctx, id: number) {
  const i = await one(sql, sql`select i.*, p.name as partner, p.email from invoices i join partners p on p.id = i.partner_id where i.id = ${id} and side = 'sale'`)
  const c = await setting(sql, 'company'), lines = await sql`select * from invoice_lines where invoice_id = ${id} order by id`, td = 'style="padding:6px 10px;border-bottom:1px solid #ddd"'
  const word = (ar: string, en: string) => `${ar} / ${en}`, title = i.kind === 'credit' ? word('إشعار دائن', 'Credit note') : word('فاتورة ضريبية', 'Tax invoice') // whoever receives it may read either language
  const head = [word('البيان', 'Description'), word('الكمية', 'Qty'), word('السعر', 'Price'), word('الصافي', 'Net'), word('الضريبة', 'Tax')]
  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;max-width:680px"><h2>${esc(c.name)}</h2><p>${word('الرقم الضريبي', 'Tax number')}: ${esc(c.tax_number)}</p><h3>${title} <span dir="ltr">${esc(i.number)}</span></h3><p>${word('العميل', 'Customer')}: ${esc(i.partner)}<br>${word('التاريخ', 'Date')}: ${i.date}<br>${word('الاستحقاق', 'Due date')}: ${i.due_date}</p>
    <table style="border-collapse:collapse;width:100%"><tr>${head.map((h) => `<th ${td}>${h}</th>`).join('')}</tr>${lines.map((l) => `<tr><td ${td}>${esc(l.description)}</td><td ${td}>${D(l.qty)}</td><td ${td}>${D(l.price)}</td><td ${td}>${l.net}</td><td ${td}>${l.tax}</td></tr>`).join('')}</table>
    <p><b>${word('الإجمالي شامل الضريبة', 'Total including tax')}: ${i.total} ${esc(i.currency)}</b></p></div>`
  const [e] = await sql`select xml from einvoices where invoice_id = ${id}`
  return { to: i.email as string | null, subject: `${title} ${i.number} — ${c.name}`, html, files: e ? [{ name: `${i.number}.xml`, type: 'application/xml', content: e.xml as string }] : [] }
}

// ───────────── Attachments ─────────────
// document type → [table, module whose permission applies]; the row must exist and the user must be able to see it
const DOCS: Record<string, [string, string]> = {
  sale_order: ['orders', 'sales'], purchase_order: ['orders', 'purchase'], sale_invoice: ['invoices', 'sales'], purchase_invoice: ['invoices', 'purchase'], requisition: ['requisitions', 'purchase'], rfq: ['rfqs', 'purchase'], contract: ['contracts', 'purchase'],
  delivery: ['deliveries', 'inventory'], transfer: ['transfers', 'inventory'], reservation: ['reservations', 'inventory'], inspection: ['inspections', 'inventory'], product: ['products', 'inventory'], partner: ['partners', 'partners'], certificate: ['certificates', 'purchase'], payment: ['payments', 'finance'], journal: ['journal_entries', 'finance'], employee: ['employees', 'hr'], asset: ['assets', 'assets'], project: ['projects', 'projects'], work_order: ['work_orders', 'assets'], equipment: ['equipment', 'assets'], ticket: ['tickets', 'crm'],
}
const MAX_FILE = 10 * 1024 * 1024
async function docAccess(c: Ctx, type: string, id: number, write: boolean) {
  if (type === 'claim') { // receipts: also open to the employee whose claim it is
    const x = await one(c.sql, c.sql`select c.created_by, lower(e.email) = lower(${c.user.email}) as own from claims c join employees e on e.id = c.employee_id where c.id = ${id}`)
    if (!x.own && x.created_by !== c.user.id && !(write ? can(c.user, 'hr:write') : can(c.user, 'hr:read') || can(c.user, 'finance:read'))) notFound()
    return 'hr'
  }
  const [table, mod] = Object.hasOwn(DOCS, type) ? DOCS[type]! : notFound()
  need(c.user, `${mod}:${write ? 'write' : 'read'}`)
  const side = ['orders', 'invoices'].includes(table) ? c.sql`and side = ${type.split('_')[0]!}` : c.sql``
  await one(c.sql, c.sql`select 1 as ok from ${c.sql(table)} where id = ${id} ${side}`)
  return mod
}

export function commsRoutes(app: FastifyInstance) {
  const tag = 'Attachments and messages'
  route(app, { method: 'GET', url: '/attachments', perm: null, tag, summary: 'Files of a document', query: z.object({ doc_type: z.string().max(40), doc_id: zId }) }, async (c) => {
    await docAccess(c, c.query.doc_type, c.query.doc_id, false)
    return c.sql`select a.id, a.name, a.mime, a.size, a.created_at, a.created_by, u.name as author from attachments a left join users u on u.id = a.created_by where doc_type = ${c.query.doc_type} and doc_id = ${c.query.doc_id} order by a.id`
  })
  app.register(async (raw) => { // file bodies are bytes, not JSON
    raw.removeAllContentTypeParsers()
    raw.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_FILE }, (_r, body, done) => done(null, body))
    raw.route({
      method: 'POST', url: '/api/attachments', bodyLimit: MAX_FILE,
      schema: { tags: [tag], summary: 'Upload a file (raw body, up to 10 MB)', querystring: z.object({ doc_type: z.string().max(40), doc_id: zId, name: z.string().trim().min(1).max(200) }) },
      handler: async (req) => {
        const user = req.user ?? fail('يرجى تسجيل الدخول', 'Please sign in', 401), q = req.query as Row, data = req.body as Buffer
        if (!Buffer.isBuffer(data) || !data.length) fail('الملف فارغ', 'The file is empty')
        return transact(user, async (c) => {
          await docAccess(c, q.doc_type, q.doc_id, true)
          const mime = String(req.headers['content-type'] ?? 'application/octet-stream').split(';')[0]!.slice(0, 100)
          return (await c.sql`insert into attachments ${c.sql({ doc_type: q.doc_type, doc_id: q.doc_id, name: q.name.replace(/[\\/\u0000-\u001f]/g, '_'), mime, size: data.length, data, created_by: user.id })} returning id, name, size`)[0]
        })
      },
    })
  })
  app.route({
    method: 'GET', url: '/api/attachments/:id/file', schema: { tags: [tag], summary: 'Download a file', params: z.object({ id: zId }) },
    handler: async (req, reply) => {
      const user = req.user ?? fail('يرجى تسجيل الدخول', 'Please sign in', 401)
      const f = await transact(user, async (c) => {
        const a = await one(c.sql, c.sql`select * from attachments where id = ${(req.params as Row).id}`)
        await docAccess(c, a.doc_type, a.doc_id, false)
        return a
      })
      // always a download and never a page: an uploaded file must not run in this site's name
      return reply.headers({ 'content-type': 'application/octet-stream', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}` }).send(f.data)
    },
  })
  route(app, { method: 'POST', url: '/attachments/:id/delete', perm: null, tag, summary: 'Delete a file' }, async (c) => {
    const a = await one(c.sql, c.sql`select id, doc_type, doc_id, created_by from attachments where id = ${c.id}`)
    const mod = await docAccess(c, a.doc_type, a.doc_id, true)
    if (a.created_by !== c.user.id && !can(c.user, `${mod}:approve`)) fail('يحذف المرفق من رفعه أو من يملك صلاحية الاعتماد', 'Only the uploader or an approver may delete this file', 403)
    await c.sql`delete from attachments where id = ${c.id}`
  })

  route(app, { method: 'GET', url: '/notifications', perm: null, tag, summary: 'My notifications' }, async ({ sql, user }) => ({
    unread: (await sql`select count(*)::int as n from notifications where user_id = ${user.id} and read_at is null`)[0]!.n,
    rows: await sql`select id, ar, en, link, created_at, read_at from notifications where user_id = ${user.id} order by id desc limit 30`,
  }))
  route(app, { method: 'POST', url: '/notifications/read', perm: null, tag, summary: 'Mark all as read' }, async ({ sql, user }) => { await sql`update notifications set read_at = now() where user_id = ${user.id} and read_at is null` })

  route(app, { method: 'GET', url: '/emails', perm: 'admin:read', tag, summary: 'Outbox', query: zList }, ({ sql, query }) => list(sql, sql`select id, recipient, subject, status, attempts, error, created_at, sent_at from emails`, query, { search: ['recipient', 'subject'], filters: ['status'] }))
  route(app, { method: 'POST', url: '/emails/test', perm: 'admin:write', tag, summary: 'Send a test message now', body: z.object({ to: z.email().max(200) }) }, async ({ sql, body }) => {
    const { from, mail } = await transport(sql)
    try { await mail.sendMail({ from, to: body.to, subject: 'SAMER ERP', text: 'رسالة تجريبية من SAMER ERP. الإعدادات صحيحة.\nTest message: your settings work.' }) }
    catch (e: any) { fail(`رفض خادم البريد الرسالة: ${e?.message}`, `The mail server refused the message: ${e?.message}`) }
  })
  route(app, { method: 'POST', url: '/emails/:id/retry', perm: 'admin:write', tag, summary: 'Try a failed message again' }, ({ sql, id }) => one(sql, sql`update emails set status = 'queued', attempts = 0, next_at = now() where id = ${id} and status = 'failed' returning id, status`))
  route(app, { method: 'POST', url: '/sales/invoices/:id/email', perm: 'sales:write', tag, summary: 'Send the invoice to the customer', body: z.object({ to: z.email().max(200).nullish() }) }, async (c) => {
    if (!(await setting(c.sql, 'smtp'))?.host) fail('أدخل إعدادات خادم البريد أولاً', 'Set up the mail server first')
    const m = await invoiceMail(c, c.id)
    return queueMail(c, c.body.to ?? m.to ?? fail('لا يوجد بريد لهذا العميل', 'This customer has no e-mail address'), m.subject, m.html, m.files)
  })
}
