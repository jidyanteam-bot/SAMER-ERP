import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, can, fail, list, one, route, setting, zId, zList, zPrice } from '../core.ts'
import { BASES } from '../bootstrap.ts'
import { db, type Row, type Tx } from '../db.ts'
import { matchStep, newSecret } from '../totp.ts'
import { deviceOf } from './link.ts'
import { validVatNumber } from './einvoice.ts'

/** Whether anything has been written that is worth money: from then on the currency of the books stands. */
const inUse = async (sql: Tx) => {
  for (const t of ['journal_entries', 'stock_moves', 'orders', 'invoices', 'payments', 'contracts', 'rfqs', 'recurring', 'requisitions', 'production_orders', 'ship_bills', 'assets', 'payroll_runs', 'claims', 'projects', 'budgets']) if ((await sql`select 1 from ${sql(t)} limit 1`).length) return true
  return false
}

const kdf = promisify(scrypt) as (p: string, s: string, n: number) => Promise<Buffer>
export async function hashPassword(p: string) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${(await kdf(p, salt, 32)).toString('hex')}`
}
async function verify(p: string, stored: string) {
  const [salt, hash] = stored.split(':') as [string, string]
  return timingSafeEqual(await kdf(p, salt, 32), Buffer.from(hash, 'hex'))
}
const DUMMY = await hashPassword(randomBytes(8).toString('hex')) // unknown e-mails take as long as wrong passwords
const digest = (t: string) => createHash('sha256').update(t).digest('hex')

export const MODULES = ['finance', 'sales', 'purchase', 'inventory', 'manufacturing', 'hr', 'assets', 'crm', 'projects', 'partners', 'admin'] as const
const zPerm = z.string().refine((p) => p === '*' || (/^\w+:(read|write|approve)$/.test(p) && MODULES.includes(p.split(':')[0] as any)), 'unknown permission')
const zPassword = z.string().min(10).max(200)

/** The user's account inside a company, found by e-mail. Passwords and sign-in exist only in the first company. */
const membership = async (sql: Tx, schema: string, email: string): Promise<Row | undefined> =>
  (await sql`select u.id, u.name, u.username, u.email, r.name as role, r.name_en as role_en, r.permissions from ${sql(`${schema}.users`)} u join ${sql(`${schema}.roles`)} r on r.id = u.role_id where lower(u.email) = lower(${email}) and u.active`)[0]

/** After the right password: the code of the user's authenticator app, or one of the recovery codes, each of which works once. */
async function secondStep(user: number, given?: string) {
  const [f] = await db`select * from public.totp where user_id = ${user} and enabled`
  if (!f) return
  const code = (given ?? '').replace(/[\s-]/g, '').toUpperCase()
  if (!code) fail('أدخل رمز التحقق من تطبيق المصادقة', 'Enter the code from your authenticator app', 428)
  const step = matchStep(f.secret, code, Number(f.last_step))
  // the conditions repeat what was just read, so of two sign-ins with one code only the first succeeds
  const used = step !== null ? await db`update public.totp set last_step = ${step} where user_id = ${user} and last_step < ${step} returning 1` : await db`update public.totp set recovery = array_remove(recovery, ${digest(code)}) where user_id = ${user} and ${digest(code)} = any(recovery) returning 1`
  if (!used.length) fail('رمز التحقق غير صحيح', 'Wrong verification code', 401)
}

export function authRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (req) => {
    req.user = null; req.device = null; req.sessionHash = null
    const token = req.cookies?.sid
    if (!token || !req.url.startsWith('/api')) return
    const [u] = await db`select u.id, u.name, u.username, u.email, r.name as role, r.name_en as role_en, r.permissions, c.id as company_id, c.schema, s.device_id from public.sessions s join public.users u on u.id = s.user_id join public.roles r on r.id = u.role_id join public.companies c on c.id = s.company_id
      where s.token_hash = ${digest(token)} and s.expires_at > now() and u.active`
    if (!u) return
    const { company_id, schema, device_id, ...home } = u as Row
    req.device = device_id; req.sessionHash = digest(token)
    const member = company_id === 1 ? home : await membership(db as unknown as Tx, schema, home.email)
    // someone removed from a company falls back to their own, never to the other company's data
    req.user = member ? { ...member, home_id: home.id, company: { id: company_id, schema } } as any : { ...home, home_id: home.id, company: { id: 1, schema: 'public' } } as any
  })
  app.post('/api/auth/login', { schema: { tags: ['Auth'], summary: 'Sign in with a user name (or the e-mail it stands for) and a password', body: z.object({ username: z.string().max(200).optional(), email: z.string().max(200).optional(), password: z.string().max(200), code: z.string().trim().max(20).optional() }).refine((b) => b.username || b.email, { path: ['username'], message: 'required' }) }, config: { rateLimit: { max: Number(process.env.LOGIN_RATE_LIMIT ?? 10), timeWindow: '1 minute' } } }, async (req, reply) => {
    const { username, email, password, code } = req.body as Row, who = String(username || email).trim().toLowerCase()
    // a user name never holds an @, so the two cannot be confused
    const [u] = await db`select * from users where ${who.includes('@') ? db`lower(email)` : db`username`} = ${who} and active`
    if (!(await verify(password, u?.password_hash ?? DUMMY)) || !u) fail('اسم المستخدم أو كلمة المرور غير صحيحة', 'Wrong user name or password', 401)
    await secondStep(u!.id, code)
    const token = randomBytes(32).toString('base64url')
    await db`delete from sessions where expires_at < now()`
    const device = await deviceOf(req.cookies.dev) // so that ending the link also ends a sign-in with a password on that device
    await db`insert into sessions (token_hash, user_id, expires_at, device_id) values (${digest(token)}, ${u!.id}, now() + interval '12 hours', ${device && !device.ended_at ? device.id : null})`
    // SameSite=Strict keeps other sites from sending the cookie, which closes CSRF
    reply.setCookie('sid', token, { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/', maxAge: 43200 })
    return { ok: true }
  })
  app.post('/api/auth/company', { schema: { tags: ['Auth'], summary: 'Work in another company', body: z.object({ id: zId }) } }, async (req) => {
    const user = req.user ?? fail('يرجى تسجيل الدخول', 'Please sign in', 401), sql = db as unknown as Tx
    const c = await one(sql, sql`select * from public.companies where id = ${(req.body as Row).id}`)
    if (c.id !== 1 && !(await membership(sql, c.schema, user.email))) fail('ليس لك حساب في هذه الشركة', 'You have no account in this company', 403)
    await db`update public.sessions set company_id = ${c.id} where token_hash = ${digest(req.cookies.sid!)}`
    return { ok: true }
  })
  app.post('/api/auth/logout', { schema: { tags: ['Auth'] } }, async (req, reply) => {
    if (req.cookies.sid) await db`delete from sessions where token_hash = ${digest(req.cookies.sid)}`
    reply.clearCookie('sid', { path: '/' })
    return { ok: true }
  })
  route(app, { method: 'GET', url: '/auth/me', perm: null, tag: 'Auth', summary: 'Current user' }, async ({ sql, user }) => {
    const companies: Row[] = []
    for (const c of await sql`select id, schema, name from public.companies order by id`) if (c.id === 1 || c.id === user.company.id || (await membership(sql, c.schema, user.email)))
      companies.push({ id: c.id, name: (await sql`select value->>'name' as name from ${sql(`${c.schema}.settings`)} where key = 'company'`)[0]?.name ?? c.name })
    const { home_id, company, ...u } = user
    return { ...u, company_id: company.id, companies }
  })
  route(app, { method: 'POST', url: '/auth/password', perm: null, tag: 'Auth', summary: 'Change own password', body: z.object({ current: z.string().max(200), next: zPassword }) }, async ({ sql, user, body }) => {
    const u = await one(sql, sql`select password_hash from public.users where id = ${user.home_id}`)
    if (!(await verify(body.current, u.password_hash))) fail('كلمة المرور الحالية غير صحيحة', 'Current password is wrong')
    await sql`update public.users set password_hash = ${await hashPassword(body.next)} where id = ${user.home_id}`
    await sql`delete from public.sessions where user_id = ${user.home_id}`
  })

  // ── Two-step sign-in ──
  const own = async (sql: Tx, id: number, password: string) => { if (!(await verify(password, (await one(sql, sql`select password_hash from public.users where id = ${id}`)).password_hash))) fail('كلمة المرور الحالية غير صحيحة', 'Current password is wrong') }
  const zProof = z.object({ password: z.string().max(200) })
  route(app, { method: 'GET', url: '/auth/totp', perm: null, tag: 'Auth', summary: 'Is two-step sign-in on?' }, async ({ sql, user }) => { const [f] = await sql`select enabled, cardinality(recovery) as codes from public.totp where user_id = ${user.home_id}`; return { enabled: !!f?.enabled, codes: f?.codes ?? 0 } })
  route(app, { method: 'POST', url: '/auth/totp/setup', perm: null, tag: 'Auth', summary: 'Start two-step sign-in: the secret for the authenticator app', body: zProof }, async ({ sql, user, body }) => {
    await own(sql, user.home_id, body.password)
    if ((await sql`select 1 from public.totp where user_id = ${user.home_id} and enabled`).length) fail('التحقق بخطوتين مفعّل', 'Two-step sign-in is already on')
    const secret = newSecret()
    await sql`insert into public.totp (user_id, secret) values (${user.home_id}, ${secret}) on conflict (user_id) do update set secret = excluded.secret, last_step = 0, recovery = '{}'`
    return { secret, uri: `otpauth://totp/${encodeURIComponent(`SAMER ERP:${user.email}`)}?secret=${secret}&issuer=SAMER%20ERP` }
  })
  route(app, { method: 'POST', url: '/auth/totp/enable', perm: null, tag: 'Auth', summary: 'Prove the app works and turn two-step sign-in on', body: z.object({ code: z.string().trim().max(20) }) }, async ({ sql, user, body }) => {
    const f = await one(sql, sql`select * from public.totp where user_id = ${user.home_id} and not enabled for update`), step = matchStep(f.secret, body.code.replace(/\s/g, ''), Number(f.last_step))
    if (step === null) fail('رمز التحقق غير صحيح', 'Wrong verification code')
    const codes = Array.from({ length: 8 }, () => newSecret().slice(0, 10))
    await sql`update public.totp set enabled = true, last_step = ${step}, recovery = ${codes.map(digest)} where user_id = ${user.home_id}`
    return { codes: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) }
  })
  route(app, { method: 'POST', url: '/auth/totp/disable', perm: null, tag: 'Auth', summary: 'Turn two-step sign-in off', body: zProof }, async ({ sql, user, body }) => { await own(sql, user.home_id, body.password); await sql`delete from public.totp where user_id = ${user.home_id}` })
}

/** The Android app that the desktop edition brings along, for phones on the same network. */
export const PHONE_APP = process.env.PHONE_APP ?? fileURLToPath(new URL('../../../../../phone/SAMER-ERP.apk', import.meta.url))
const hasPhoneApp = () => existsSync(PHONE_APP)

/** Shown in Settings by the desktop edition when it is open to the local network. */
const lanAddresses = () => process.env.SHOW_LAN !== 'true' ? [] : Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => `http://${a!.address}:${process.env.PORT}`)

export function adminRoutes(app: FastifyInstance) {
  const tag = 'Administration', read = 'admin:read', write = 'admin:write'
  route(app, { method: 'GET', url: '/users', perm: read, tag, summary: 'Users', query: zList }, ({ sql, query }) => list(sql, sql`select u.id, u.name, u.username, u.email, u.active, u.role_id, r.name as role, exists (select 1 from public.totp f join public.users h on h.id = f.user_id where h.email = u.email and f.enabled) as two_step from users u join roles r on r.id = u.role_id`, query, { search: ['name', 'username', 'email'] }))
  const zUser = z.object({ name: z.string().trim().min(1).max(200), username: z.string().trim().toLowerCase().regex(/^([a-z0-9][a-z0-9._-]{1,49})?$/, 'user name of 2 to 50 Latin letters, digits, dot, dash').nullish(), email: z.email().max(200).nullish().or(z.literal('')), role_id: zId, active: z.boolean().default(true) })
  /** The name and the e-mail belong together: with the company's domain set, either one gives the other. */
  const linked = async <T extends { username?: string | null; email?: string | null }>(sql: Tx, b: T) => {
    const domain = await setting(sql, 'email_domain') as string, { username, email, ...rest } = b
    const full = email || (username && domain ? `${username}@${domain}` : fail('اكتب البريد، أو سجّل نطاق بريد الشركة في الإعدادات ليُكوَّن من اسم المستخدم', 'Enter the e-mail, or set the company e-mail domain in Settings so it is made from the user name', 400))
    return { ...rest, email: full, ...(username && { username }) }
  }
  // someone who is not a full administrator must not be able to mint one
  const guardRole = async (c: any, roleId: number) => {
    const r = await one(c.sql, c.sql`select permissions from roles where id = ${roleId}`)
    if (r.permissions.some((p: string) => !can(c.user, p))) fail('لا يمكنك منح صلاحيات لا تملكها', 'You cannot grant permissions you do not hold', 403)
  }
  route(app, { method: 'POST', url: '/users/:id/totp-reset', perm: write, tag, summary: 'Turn two-step sign-in off for someone who lost their phone' }, async (c) => {
    if (c.user.company.id !== 1) fail('يتم ذلك من الشركة الرئيسية', 'This is done in the main company')
    await guardRole(c, (await one(c.sql, c.sql`select role_id from users where id = ${c.id}`)).role_id)
    if (!(await c.sql`delete from public.totp where user_id = ${c.id} and enabled returning 1`).length) fail('التحقق بخطوتين غير مفعّل لهذا المستخدم', 'Two-step sign-in is not on for this user')
    await c.sql`insert into audit_log (user_id, table_name, row_id, action) values (${c.user.id}, 'totp', ${String(c.id)}, 'delete')`
  })
  route(app, { method: 'POST', url: '/users', perm: write, tag, summary: 'Create user', body: zUser.extend({ password: zPassword.nullish().or(z.literal('')) }) }, async (c) => {
    await guardRole(c, c.body.role_id)
    const { password, ...given } = c.body
    if (c.user.company.id !== 1) {
      // members of another company sign in with their account in the first one
      const [known] = await c.sql`select username, email from public.users where ${given.email ? c.sql`lower(email) = ${given.email.toLowerCase()}` : c.sql`username = ${given.username ?? ''}`} and active`
      if (!known) fail('أضف هذا المستخدم في الشركة الرئيسية أولاً؛ الدخول يكون بحسابه هناك', 'Add this user in the main company first; that is the account they sign in with')
      return (await c.sql`insert into users ${c.sql({ ...given, username: known!.username, email: known!.email, password_hash: '-' })} returning id, name, username, email`)[0]
    }
    const b = await linked(c.sql, given)
    if (!password) fail('كلمة المرور مطلوبة', 'A password is required', 400)
    return (await c.sql`insert into users ${c.sql({ ...b, password_hash: await hashPassword(password!) })} returning id, name, username, email`)[0]
  })
  route(app, { method: 'PUT', url: '/users/:id', perm: write, tag, summary: 'Update user', body: zUser.extend({ password: zPassword.nullish().or(z.literal('')) }) }, async (c) => {
    const { password, ...given } = c.body
    if (password && c.user.company.id !== 1) fail('تُغيّر كلمة المرور من الشركة الرئيسية', 'Passwords are changed in the main company')
    const old = await one(c.sql, c.sql`select * from users where id = ${c.id} for no key update`)
    if (c.user.company.id !== 1 && ((given.username && given.username !== old.username) || (given.email && given.email.toLowerCase() !== old.email.toLowerCase()))) fail('يُغيَّر اسم المستخدم والبريد من الشركة الرئيسية', 'The user name and e-mail are changed in the main company')
    const b = c.user.company.id === 1 ? await linked(c.sql, given) : { ...given, username: old.username as string, email: old.email as string }
    if (c.user.company.id === 1) for (const o of await c.sql`select schema from public.companies where id <> 1`) await c.sql`update ${c.sql(`${o.schema}.users`)} set email = ${b.email}, username = ${b.username ?? old.username} where lower(email) = lower(${old.email})`
    await guardRole(c, old.role_id)
    await guardRole(c, b.role_id)
    if (c.id === c.user.id && (!b.active || b.role_id !== old.role_id)) fail('لا يمكنك إيقاف حسابك أو تغيير دورك بنفسك', 'You cannot disable yourself or change your own role')
    await c.sql`update users set ${c.sql({ ...b, ...(password ? { password_hash: await hashPassword(password) } : {}) })} where id = ${c.id}`
    if ((!b.active || password) && c.user.company.id === 1) await c.sql`delete from public.sessions where user_id = ${c.id}`
  })
  route(app, { method: 'GET', url: '/roles', perm: read, tag, summary: 'Roles', query: zList }, ({ sql, query }) => list(sql, sql`select r.*, (select count(*)::int from users where role_id = r.id) as users from roles r`, query, { search: ['name', 'name_en'], order: 'x.id' }))
  const zRole = z.object({ name: z.string().trim().min(1).max(100), name_en: z.string().trim().min(1).max(100), permissions: z.array(zPerm) })
  route(app, { method: 'POST', url: '/roles', perm: write, tag, summary: 'Create role', body: zRole }, async (c) => {
    if (c.body.permissions.some((p) => !can(c.user, p))) fail('لا يمكنك منح صلاحيات لا تملكها', 'You cannot grant permissions you do not hold', 403)
    return (await c.sql`insert into roles ${c.sql(c.body)} returning *`)[0]
  })
  route(app, { method: 'PUT', url: '/roles/:id', perm: write, tag, summary: 'Update role', body: zRole }, async (c) => {
    const old = await one(c.sql, c.sql`select * from roles where id = ${c.id} for no key update`)
    if (old.permissions.includes('*')) fail('دور مدير النظام محمي', 'The administrator role is protected', 403)
    if (c.body.permissions.some((p) => !can(c.user, p))) fail('لا يمكنك منح صلاحيات لا تملكها', 'You cannot grant permissions you do not hold', 403)
    return (await c.sql`update roles set ${c.sql(c.body)} where id = ${c.id} returning *`)[0]
  })

  const pct = z.coerce.number().min(0).max(100)
  const zSettings = z.object({
    company: z.object({ name: z.string().min(1).max(200), tax_number: z.string().max(50), address: z.string().max(500), phone: z.string().max(50),
      ...Object.fromEntries(['street', 'building', 'district', 'city', 'postal', 'cr_number', 'gln', 'zero_code', 'zero_reason'].map((k) => [k, z.string().max(200).optional()])) }),
    email_domain: z.string().trim().toLowerCase().transform((v) => v.replace(/^@/, '')).pipe(z.string().max(100).regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)?$/, 'domain such as company.com')),
    einvoicing: z.boolean(), email_notifications: z.boolean(), smtp: z.object({ host: z.string().trim().max(200), port: z.coerce.number().int().min(1).max(65535), secure: z.boolean(), user: z.string().max(200), from: z.string().max(200) }), smtp_password: z.string().max(500),
    four_eyes: z.boolean(), po_approval_limit: z.coerce.number().min(0), price_tolerance_pct: pct, insurance_employee_pct: pct, insurance_employer_pct: pct, overtime_factor: z.coerce.number().min(1).max(5),
    print: z.object({ paper: z.enum(['A4', 'A5', 'Letter', '80mm']), lang: z.enum(['screen', 'ar', 'en']), footer: z.string().max(1000), terms: z.string().max(4000), signatures: z.boolean(), logo: z.boolean(), image: z.string().max(200_000).regex(/^(data:image\/png;base64,[A-Za-z0-9+/=]+)?$/).default('') }),
  }).partial().strict()
  route(app, { method: 'GET', url: '/settings', perm: read, tag, summary: 'Settings' }, async ({ sql }) => ({ ...Object.fromEntries((await sql`select * from settings`).map((r) => [r.key, r.value])), lan_addresses: lanAddresses(), phone_app: hasPhoneApp() }))
  route(app, { method: 'PUT', url: '/settings', perm: write, tag, summary: 'Update settings', body: zSettings }, async ({ sql, body: { smtp_password, ...body } }) => {
    if (smtp_password) await sql`insert into secrets values ('smtp_password', ${smtp_password}) on conflict (key) do update set value = excluded.value`
    const company: any = body.company ?? (await one(sql, sql`select value from settings where key = 'company'`)).value, on = body.einvoicing ?? (await one(sql, sql`select value from settings where key = 'einvoicing'`)).value
    if (on && !(validVatNumber(company.tax_number) && company.street && company.city && company.postal && company.building && company.district))
      fail('الفوترة الإلكترونية تتطلب رقماً ضريبياً من 15 خانة يبدأ وينتهي بـ3، والعنوان الوطني كاملاً', 'E-invoicing needs a 15-digit VAT number that starts and ends with 3, and the full national address')
    for (const [key, value] of Object.entries(body)) await sql`update settings set value = ${sql.json(value as any)} where key = ${key}`
  })
  // The currency of the books: free to choose until something has been written in it.
  route(app, { method: 'GET', url: '/settings/currency', perm: read, tag, summary: 'Currency of the books and the dollar rate' }, async ({ sql }) => {
    const base = await setting(sql, 'base_currency') as string, rates = Object.fromEntries((await sql`select code, rate from currencies`).map((r) => [r.code, r.rate]))
    const usd = base === 'USD' ? rates.SDG && D(1).div(rates.SDG) : base === 'SDG' ? rates.USD && D(rates.USD) : null
    return { base, usd_rate: usd ? usd.toDecimalPlaces(4).toString() : null, locked: await inUse(sql) }
  })
  route(app, { method: 'PUT', url: '/settings/currency', perm: write, tag, summary: 'Choose the currency of the books (until the first document) and set the dollar rate', body: z.object({ base: z.enum(Object.keys(BASES) as [keyof typeof BASES]), usd_rate: zPrice.nullish() }) }, async ({ sql, body: b }) => {
    const old = (await one(sql, sql`select value from settings where key = 'base_currency' for update`)).value as string, other = b.base === 'SDG' ? 'USD' : 'SDG'
    if (b.usd_rate && !D(b.usd_rate).gt(0)) fail('سعر الدولار يجب أن يكون أكبر من صفر', 'The dollar rate must be greater than zero')
    if (b.base !== old) {
      if (await inUse(sql)) fail('سُجلت مستندات بالعملة الحالية فلا يمكن تغييرها. أنشئ شركة جديدة بالعملة المطلوبة من الكود OX02', 'Documents already exist in the present currency, so it cannot change. Create a new company in the other currency with code OX02')
      await sql`insert into currencies values (${b.base}, ${BASES[b.base]}, 1) on conflict (code) do update set rate = 1`
      await sql`update settings set value = ${sql.json(b.base)} where key = 'base_currency'`
      for (const t of ['partners', 'price_lists']) await sql`update ${sql(t)} set currency = ${b.base} where currency = ${old}`
      // every other rate was a rate to the old currency
      const [kept] = await sql`select currency from (select currency from partners union select currency from price_lists) x where currency not in (${b.base}, ${other}) limit 1`
      if (kept) fail(`غيّر أولاً عملة الأطراف وقوائم الأسعار المسجلة بعملة ${kept.currency}`, `First change the currency of partners and price lists kept in ${kept.currency}`)
      if (!b.usd_rate && (await sql`select 1 from partners where currency = ${other} union select 1 from price_lists where currency = ${other}`).length) fail('اكتب سعر الدولار', 'Enter the dollar rate')
      await sql`delete from currencies where code not in (${b.base}, ${b.usd_rate ? other : b.base})`
    }
    if (b.usd_rate) await sql`insert into currencies values (${other}, ${BASES[other]}, ${(b.base === 'SDG' ? D(b.usd_rate) : D(1).div(b.usd_rate).toDecimalPlaces(12)).toString()}) on conflict (code) do update set rate = excluded.rate`
  })
  route(app, { method: 'GET', url: '/audit', perm: read, tag, summary: 'Audit trail', query: zList }, ({ sql, query }) => list(sql, sql`select a.*, u.name as user_name from audit_log a left join users u on u.id = a.user_id`, query, { search: ['table_name', 'row_id', 'user_name', 'action'], filters: ['table_name', 'row_id', 'action'] }))
}
