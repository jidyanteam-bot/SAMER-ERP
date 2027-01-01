import { Decimal } from 'decimal.js'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db, useSchema, type Row, type Tx } from './db.ts'

// ── Errors: always bilingual, always safe to show to the user ──
export class AppError extends Error {
  status: number
  ar: string
  constructor(ar: string, en: string, status = 422) {
    super(en)
    this.ar = ar
    this.status = status
  }
}
export function fail(ar: string, en: string, status = 422): never {
  throw new AppError(ar, en, status)
}
export const notFound = () => fail('السجل غير موجود', 'Record not found', 404)

// ── Money ──
export type Num = string | number | Decimal
export const D = (v: Num | null | undefined) => new Decimal(v ?? 0)
export const r2 = (v: Num) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
export const sum = (xs: Num[]) => xs.reduce<Decimal>((a, b) => a.plus(b), D(0))
/** Share of `total` for `part` of `whole`; taking all of it returns `total` exactly, so nothing is ever left over. */
export const prorate = (total: Num, part: Num, whole: Num) => (D(part).eq(whole) ? D(total) : r2(D(total).times(part).div(whole)))

// ── Request context ──
// `id` is the user's row in the company they are working in; `home_id` is the account they signed in with
export type User = { id: number; name: string; email: string; role: string; permissions: string[]; home_id: number; company: { id: number; schema: string } }
export type Ctx = { sql: Tx; user: User }
export const can = (u: User, perm: string) => u.permissions.includes('*') || u.permissions.includes(perm)
/** Several permissions separated by | mean that any one of them is enough. */
export function need(u: User, perm: string) {
  const any = perm.split('|')
  if (!any.some((p) => can(u, p))) fail(`لا تملك صلاحية ${any[0]}`, `Missing permission ${any[0]}`, 403)
}

declare module 'fastify' {
  interface FastifyRequest { user: User | null }
}

const RETRY = new Set(['40001', '40P01'])
/** Runs work in one transaction, tagged with the user for the audit trail; deadlocks are retried. */
export async function transact<T>(user: User, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await db.begin(async (sql) => {
        if (user.company.id !== 1) await useSchema(sql as unknown as Tx, user.company.schema)
        await sql`select set_config('app.user_id', ${String(user.id)}, true)`
        return fn({ sql: sql as unknown as Tx, user })
      })) as T
    } catch (e: any) {
      if (!RETRY.has(e?.code) || attempt >= 4) throw e
    }
  }
}

type Spec<B extends z.ZodType, Q extends z.ZodType> = {
  method: 'GET' | 'POST' | 'PUT'
  url: string
  perm: string | null // null = any signed-in user
  tag: string
  summary: string
  body?: B
  query?: Q
}
type Input<B extends z.ZodType, Q extends z.ZodType> = Ctx & { body: z.output<B>; query: z.output<Q>; id: number; params: Row }

class Rehearsed extends Error { out: Row; constructor(out: Row) { super('rehearsed'); this.out = out } }
/** The "Check" button: does the work with every real rule, says what would be posted, and undoes all of it. */
async function rehearse(user: User, fn: (ctx: Ctx) => Promise<unknown>): Promise<Row> {
  try {
    await transact(user, async (ctx) => {
      const { sql } = ctx, last = (await sql`select coalesce(max(id), 0) as id from journal_entries`)[0]!.id
      const result = await fn(ctx)
      await sql`set constraints all immediate`
      const entries = can(user, 'finance:read') ? await sql`select a.code, a.name, a.name_en, l.debit, l.credit from journal_lines l join accounts a on a.id = l.account_id where l.entry_id > ${last} order by l.id limit 200` : []
      throw new Rehearsed({ checked: true, total: (result as Row)?.total ?? null, entries })
    })
  } catch (e) { if (e instanceof Rehearsed) return e.out; throw e }
  return { checked: true }
}

/** Every endpoint goes through here: permission → validation → single transaction. */
export function route<B extends z.ZodType, Q extends z.ZodType>(app: FastifyInstance, s: Spec<B, Q>, fn: (c: Input<B, Q>) => Promise<unknown>) {
  app.route({
    method: s.method,
    url: `/api${s.url}`,
    schema: { tags: [s.tag], summary: s.summary, ...(s.body && { body: s.body }), ...(s.query && { querystring: s.query }) },
    handler: async (req) => {
      const user = req.user ?? fail('يرجى تسجيل الدخول', 'Please sign in', 401)
      if (s.perm) need(user, s.perm)
      const params = req.params as Row
      const id = params.id === undefined ? 0 : Number(params.id)
      if (!Number.isInteger(id) || id > 2 ** 31 - 1) notFound()
      const run = (ctx: Ctx) => fn({ ...ctx, body: req.body as any, query: req.query as any, params, id })
      if (s.method !== 'GET' && req.headers['x-rehearse'] === '1') return rehearse(user, run)
      return (await transact(user, run)) ?? { ok: true }
    },
  })
}

// ── Shared validators ──
export const zId = z.coerce.number().int().positive()
export const zDate = z.iso.date()
const decimal = (places: number) =>
  z.union([z.string(), z.number()]).transform((v, c) => {
    const s = String(v).trim()
    if (!/^-?\d{1,14}(\.\d+)?$/.test(s) || D(s).decimalPlaces() > places) {
      c.addIssue({ code: 'custom', message: `number with at most ${places} decimals expected` })
      return z.NEVER
    }
    return s
  })
const atLeast = (places: number, ok: (d: Decimal) => boolean, message: string) => decimal(places).refine((v) => ok(D(v)), message)
export const zSigned = decimal(4)
export const zQty = atLeast(4, (d) => d.gt(0), 'must be greater than zero')
export const zPrice = atLeast(4, (d) => d.gte(0), 'must not be negative')
export const zMoney = atLeast(2, (d) => d.gte(0), 'must not be negative')
export const zAmount = atLeast(2, (d) => d.gt(0), 'must be greater than zero')
export const zRate = atLeast(12, (d) => d.gt(0), 'must be greater than zero')
export const zPct = atLeast(3, (d) => d.gte(0) && d.lte(100), 'must be between 0 and 100')
export const zList = z.object({
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}).catchall(z.string().max(100))

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: process.env.COMPANY_TZ ?? 'Asia/Riyadh' }).format(new Date())
export const addDays = (date: string, n: number) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10)
export const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
export const monthStart = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}-01`

/** Paged, searchable, filterable list over any SELECT. */
export async function list(sql: Tx, base: any, query: Row, o: { search: string[]; filters?: string[]; order?: string }) {
  const { q, limit, offset } = query
  let where = sql`true`
  if (q) where = sql`concat_ws(' ', ${o.search.map((c, i) => sql`${i ? sql`, ` : sql``}x.${sql(c)}`)}) ilike ${'%' + String(q).replace(/[\\%_]/g, '\\$&') + '%'}`
  for (const f of o.filters ?? []) if (query[f]) where = sql`${where} and x.${sql(f)}::text = any(${String(query[f]).split(',')})` // one value, or several: draft,pending
  const rows = await sql`select x.*, count(*) over ()::int as _total from (${base}) x where ${where} order by ${sql.unsafe(o.order ?? 'x.id desc')} limit ${limit} offset ${offset}`
  const total = rows[0]?._total ?? 0
  return { rows: rows.map(({ _total, ...r }) => r), total }
}

export async function one(sql: Tx, q: Promise<any>): Promise<Row> {
  const [row] = await q
  return row ?? notFound()
}

/** Gapless numbering: the counter row stays locked until the document commits (or rolls back). */
export async function nextNumber(sql: Tx, prefix: string, date: string) {
  const year = Number(date.slice(0, 4))
  const [r] = await sql`insert into sequences values (${prefix}, ${year}, 1) on conflict (prefix, year) do update set last = sequences.last + 1 returning last`
  return `${prefix}-${year}-${String(r!.last).padStart(5, '0')}`
}

export async function setting<T = any>(sql: Tx, key: string): Promise<T> {
  const [r] = await sql`select value from settings where key = ${key}`
  return r?.value as T
}
/** Segregation of duties: whoever created a document may not approve it (unless switched off in settings). */
export async function fourEyes(ctx: Ctx, createdBy: number | null) {
  if (createdBy === ctx.user.id && (await setting(ctx.sql, 'four_eyes')))
    fail('مبدأ الفصل بين المهام: لا يمكن لمنشئ المستند اعتماده', 'Segregation of duties: the creator cannot approve this document', 403)
}
