import type { FastifyInstance } from 'fastify'
import { changedAll } from '../live.ts'
import { z } from 'zod'
import { D, addDays, can, fail, list, need, route, setting, today, transact, zDate, zList, zRate, type Ctx } from '../core.ts'
import { companySchemas, db, useSchema, type Row, type Tx } from '../db.ts'
import { SOURCES, collect } from '../fxsource.ts'
import { notify } from './comms.ts'

const NAMES: Record<string, string> = { SDG: 'جنيه سوداني', USD: 'دولار أمريكي', EUR: 'يورو', GBP: 'جنيه إسترليني', SAR: 'ريال سعودي', AED: 'درهم إماراتي', QAR: 'ريال قطري', KWD: 'دينار كويتي', BHD: 'دينار بحريني', OMR: 'ريال عماني', JOD: 'دينار أردني', EGP: 'جنيه مصري', TRY: 'ليرة تركية', JPY: 'ين ياباني', CNY: 'يوان صيني', CHF: 'فرنك سويسري', CAD: 'دولار كندي' }
type Config = { source: string; side: 'buy' | 'mid' | 'sell'; every: number; max_change: number; max_age: number; link: { url: string; marker: string } | null }
type Held = { code: string; old: string; rate: string; reason: 'jump' | 'old'; date: string }
type State = { checked_at: Date | string | null; errors: Record<string, string>; held: Held[] }
const DEFAULT: Config = { source: 'manual', side: 'mid', every: 6, max_change: 20, max_age: 7, link: null }
export const config = async (sql: Tx): Promise<Config> => ({ ...DEFAULT, ...(await setting(sql, 'fx_rates')) })
const state = async (sql: Tx) => (await sql`select checked_at, errors, held from fx_state`)[0] as unknown as State
const note = (sql: Tx, s: Partial<State>) => sql`update fx_state set ${sql({ ...s, ...(s.errors && { errors: sql.json(s.errors) }), ...(s.held && { held: sql.json(s.held as any) }) } as Row)}`
const named = (code: string) => SOURCES.find((s) => s.code === code)

/** What the newest figures of a source make each currency worth in the currency of the books. */
async function worth(sql: Tx, source: string, side: Config['side'], given?: string) {
  const base = await setting(sql, 'base_currency') as string, out = new Map<string, { rate: string; date: string }>()
  const newest = await sql`select distinct on (currency) currency, buy, sell, on_date from fx_rates where source = ${source} order by currency, on_date desc`
  const pounds = new Map(newest.map((r) => [r.currency as string, { v: side === 'mid' ? D(r.buy).plus(r.sell).div(2) : D(r[side]), date: r.on_date as string }])).set('SDG', { v: D(1), date: today() })
  const unit = given ? { v: D(given), date: today() } : pounds.get(base)
  if (unit) for (const [code, p] of pounds) if (code !== base) { const rate = p.v.div(unit.v).toDecimalPlaces(12); if (rate.gt(0)) out.set(code, { rate: rate.toFixed(), date: p.date < unit.date ? p.date : unit.date }) }
  return { base, rates: out }
}
/**
 * Puts the figures of a source to work. Currencies the company does not keep are left out unless asked for by name.
 * On its own it never follows a figure that is too old or too far from the present one: a person decides on those.
 */
async function apply(sql: Tx, source: string, c: Config, o: { only?: string[]; approved?: boolean; unit?: string } = {}) {
  const { base, rates } = await worth(sql, source, c.side, o.unit), mine = new Map((await sql`select code, rate from currencies order by code for no key update`).map((r) => [r.code as string, r.rate as string]))
  const codes = o.only ?? [...new Set([...mine.keys(), ...(base === 'SDG' ? ['USD'] : ['SDG'])])], oldest = addDays(today(), -c.max_age), held: Held[] = [], changed: Row[] = []
  await sql`select set_config('app.fx_source', ${source}, true)`
  for (const code of codes) {
    const next = rates.get(code), old = mine.get(code)
    if (code === base || !next) continue
    if (source !== 'manual' && next.date < oldest) { held.push({ code, old: old ?? '0', rate: next.rate, reason: 'old', date: next.date }); continue }
    if (old && D(old).eq(next.rate)) continue
    if (!o.approved && old && D(next.rate).div(old).minus(1).abs().times(100).gt(c.max_change)) { held.push({ code, old, rate: next.rate, reason: 'jump', date: next.date }); continue }
    await sql`insert into currencies values (${code}, ${NAMES[code] ?? code}, ${next.rate}) on conflict (code) do update set rate = excluded.rate`
    changed.push({ code, old: old ?? null, rate: next.rate })
  }
  await sql`select set_config('app.fx_source', '', true)`
  return { changed, held, missing: codes.filter((x) => x !== base && !rates.has(x)) }
}

/** Reads the sources for one company and, when it follows one of them, brings its rates up to date. The network is read outside any transaction. */
async function refresh(tx: <T>(fn: (c: Ctx) => Promise<T>) => Promise<T>, got?: Awaited<ReturnType<typeof collect>>) {
  const c = await tx(({ sql }) => config(sql)), { readings, errors } = !got || c.link ? await collect(c.link, today()) : got
  return tx(async (ctx) => {
    const { sql } = ctx, now = await config(sql), before = await state(sql), limit = addDays(today(), 1)
    const rows = readings.filter((r) => r.date <= limit).map((r) => ({ source: r.source, currency: r.currency, on_date: r.date, buy: String(r.buy), sell: String(r.sell), url: r.url }))
    for (let i = 0; i < rows.length; i += 500) await sql`insert into fx_rates ${sql(rows.slice(i, i + 500))} on conflict (source, currency, on_date) do update set buy = excluded.buy, sell = excluded.sell, url = excluded.url, fetched_at = now()
      where (fx_rates.buy, fx_rates.sell) is distinct from (excluded.buy, excluded.sell)`
    const r = now.source === 'manual' ? { changed: [], held: [], missing: [] } : await apply(sql, now.source, now)
    const fresh = r.held.filter((h) => !before.held.some((b) => b.code === h.code && b.rate === h.rate && b.reason === h.reason))
    if (fresh.length) await notify(ctx, { perm: 'finance:write', link: '/rates', ar: `أسعار صرف تنتظر قرارك: ${fresh.map((h) => h.code).join('، ')}`, en: `Exchange rates wait for your decision: ${fresh.map((h) => h.code).join(', ')}` })
    await note(sql, { checked_at: new Date().toISOString(), errors, held: r.held })
    return { ...r, errors, read: rows.length }
  })
}
/** Refreshes the companies whose time has come. What was read serves all of them. */
export async function refreshDue() {
  let got: Awaited<ReturnType<typeof collect>> | undefined
  for (const schema of await companySchemas()) {
    const tx = <T>(fn: (c: Ctx) => Promise<T>) => db.begin(async (s) => { const sql = s as unknown as Tx; await useSchema(sql, schema); return fn({ sql, user: { id: null } as any }) }) as Promise<T>
    const due = await tx(async ({ sql }) => {
      await sql`select 1 from fx_state for update`
      const c = await config(sql), s = await state(sql)
      if (c.source === 'manual') return false
      // a source that did not answer is asked again sooner
      const hours = s.errors[named(c.source)?.via ?? 'link'] ? Math.min(1, c.every) : c.every
      if (s.checked_at && Date.now() - new Date(s.checked_at).getTime() < hours * 36e5) return false
      await note(sql, { checked_at: new Date().toISOString() }) // taken: another server need not ask as well
      return true
    })
    if (!due) continue
    got ??= await collect(null, today())
    await refresh(tx, got)
  }
}
export function startRates(log: (e: unknown) => void) {
  let busy = false
  const run = async () => { if (busy) return; busy = true; try { await refreshDue(); void changedAll() } catch (e) { log(e) } finally { busy = false } }
  const first = setTimeout(run, 10_000), timer = setInterval(run, 5 * 60_000)
  return () => { clearTimeout(first); clearInterval(timer) }
}

export function rateRoutes(app: FastifyInstance) {
  const tag = 'Finance', read = 'finance:read', write = 'finance:write', codes = z.string().regex(/^[A-Z]{3}$/)
  const zConfig = z.object({
    source: z.enum(['manual', ...SOURCES.map((s) => s.code)] as [string, ...string[]]), side: z.enum(['buy', 'mid', 'sell']).default('mid'), every: z.coerce.number().int().min(1).max(168).default(6),
    max_change: z.coerce.number().min(1).max(500).default(20), max_age: z.coerce.number().int().min(1).max(60).default(7),
    link: z.object({ url: z.url({ protocol: /^https$/ }).max(500), marker: z.string().max(200).default('') }).nullish(),
  })
  route(app, { method: 'GET', url: '/rates', perm: read, tag, summary: 'Exchange rates in use, where they come from, and what each source says' }, async ({ sql, user }) => {
    const c = await config(sql), base = await setting(sql, 'base_currency') as string
    const newest = await sql`select distinct on (source, currency) source, currency, buy, sell, on_date as date, url from fx_rates order by source, currency, on_date desc`
    const used = await sql`select c.code, c.name, c.rate, x.source, x.at from currencies c left join lateral (select source, at from fx_changes where currency = c.code order by id desc limit 1) x on true order by c.code`
    const each = new Map<string, Record<string, Row>>()
    for (const { source, currency, ...r } of newest) each.set(source, { ...each.get(source), [currency]: r })
    return { base, config: { ...c, link: can(user, write) ? c.link : null }, state: await state(sql), currencies: used, oldest: addDays(today(), -c.max_age), sources: [{ code: 'manual', kind: 'manual', ar: 'إدخال يدوي', en: 'Entered by hand' }, ...SOURCES].map((s) => ({ ...s, rates: each.get(s.code) ?? {} })) }
  })
  route(app, { method: 'GET', url: '/rates/history', perm: read, tag, summary: 'A currency day by day: the middle bank and the middle of the parallel market', query: z.object({ currency: codes.default('USD'), days: z.coerce.number().int().min(7).max(730).default(90) }) }, ({ sql, query: q }) => sql`
    select on_date as date, round((percentile_cont(0.5) within group (order by ((buy + sell) / 2)::float8) filter (where source like 'bank%'))::numeric, 4) as banks,
      round((percentile_cont(0.5) within group (order by ((buy + sell) / 2)::float8) filter (where source like 'market%'))::numeric, 4) as market
    from fx_rates where currency = ${q.currency} and on_date > ${addDays(today(), -q.days)} and source ~ '^(bank|market)' group by on_date order by on_date`)
  route(app, { method: 'GET', url: '/rates/list', perm: read, tag, summary: 'Every figure received or entered', query: zList }, ({ sql, query }) => list(sql, sql`select r.id, r.source, r.currency, r.on_date as date, r.buy, r.sell, r.url, r.fetched_at, u.name as creator from fx_rates r left join users u on u.id = r.user_id`, query, { search: ['source', 'currency', 'date'], filters: ['source', 'currency'], order: 'x.date desc, x.source, x.currency' }))
  route(app, { method: 'GET', url: '/rates/changes', perm: read, tag, summary: 'Every change of a rate the documents use', query: zList }, ({ sql, query }) => list(sql, sql`select c.*, round((c.new_rate / nullif(c.old_rate, 0) - 1) * 100, 2) as pct, u.name as creator from fx_changes c left join users u on u.id = c.user_id`, query, { search: ['currency', 'source', 'creator'], filters: ['currency', 'source'] }))

  route(app, { method: 'PUT', url: '/rates/settings', perm: write, tag, summary: 'Rates by hand, or from a chosen source on their own', body: zConfig }, async ({ sql, body: b }) => {
    if (b.source === 'link' && !b.link?.url) fail('اكتب عنوان الصفحة التي تُقرأ منها الأسعار', 'Enter the address of the page the rates are read from')
    const c: Config = { ...b, link: b.link ?? null }, old = await config(sql), moved = JSON.stringify(old.link) !== JSON.stringify(c.link)
    if (moved) await sql`delete from fx_rates where source = 'link'`
    const [last] = await sql`select max(on_date) as d from fx_rates where source = ${c.source}`
    if (c.source !== 'manual' && last?.d && last.d < addDays(today(), -c.max_age)) fail(`آخر نشرة من هذا المصدر بتاريخ ${last.d}، وهي أقدم من الحد المسموح. اختر مصدراً آخر`, `The last bulletin of this source is dated ${last.d}, older than the limit. Choose another source`)
    await sql`insert into settings values ('fx_rates', ${sql.json(c as any)}) on conflict (key) do update set value = excluded.value`
    // whoever chooses the source has seen its figures, so the first change is not held back
    const r = c.source === 'manual' ? { changed: [], held: [], missing: [] } : await apply(sql, c.source, c, { approved: true })
    await note(sql, { held: r.held, ...(moved && { checked_at: null }) })
    return r
  })
  route(app, { method: 'POST', url: '/rates', perm: write, tag, summary: 'Enter rates by hand, in Sudanese pounds for one unit', body: z.object({ date: zDate.optional(), lines: z.array(z.object({ currency: codes, rate: zRate })).min(1).max(50) }) }, async ({ sql, user, body: b }) => {
    const date = b.date ?? today()
    if (date > today()) fail('لا يُسجل سعر صرف بتاريخ لم يأتِ بعد', 'A rate cannot be dated in the future')
    if (new Set(b.lines.map((l) => l.currency)).size < b.lines.length) fail('العملة مكررة', 'The same currency is entered twice')
    if (b.lines.some((l) => l.currency === 'SDG')) fail('الأسعار تُكتب بالجنيه السوداني، فلا سعر للجنيه نفسه', 'Rates are written in Sudanese pounds, so the pound itself has none')
    for (const l of b.lines) await sql`insert into fx_rates ${sql({ source: 'manual', currency: l.currency, on_date: date, buy: l.rate, sell: l.rate, user_id: user.id })} on conflict (source, currency, on_date) do update set buy = excluded.buy, sell = excluded.sell, user_id = excluded.user_id, fetched_at = now()`
    const c = await config(sql)
    if (c.source !== 'manual') return { changed: [], held: [], missing: [], kept: true }
    // books in dollars: without a new price for the dollar itself, the other currencies are measured by the one in use
    const base = await setting(sql, 'base_currency') as string, whole = base === 'SDG' || b.lines.some((l) => l.currency === base), [pound] = await sql`select rate from currencies where code = 'SDG'`
    if (!whole && !pound) fail('اكتب سعر الدولار أيضاً', 'Enter the dollar rate as well')
    return apply(sql, 'manual', c, { approved: true, only: [...b.lines.map((l) => l.currency), ...(whole && base !== 'SDG' ? ['SDG'] : [])], ...(!whole && { unit: D(1).div(pound!.rate).toFixed() }) })
  })
  route(app, { method: 'POST', url: '/rates/apply', perm: write, tag, summary: 'Approve rates that were held back, or add a currency from a source', body: z.object({ source: z.enum(SOURCES.map((s) => s.code) as [string, ...string[]]).optional(), currencies: z.array(codes).min(1).max(50) }) }, async ({ sql, body: b }) => {
    const c = await config(sql), source = b.source ?? c.source
    if (source === 'manual') fail('اختر المصدر أولاً', 'Choose the source first')
    const r = await apply(sql, source, c, { approved: true, only: b.currencies })
    if (r.held.length) fail(`آخر نشرة من هذا المصدر بتاريخ ${r.held[0]!.date}، وهي أقدم من الحد المسموح`, `The last bulletin of this source is dated ${r.held[0]!.date}, older than the limit`)
    if (r.missing.length) fail(`لا سعر لدى هذا المصدر للعملة ${r.missing.join('، ')}`, `This source has no rate for ${r.missing.join(', ')}`)
    await note(sql, { held: (await state(sql)).held.filter((h) => !b.currencies.includes(h.code)) })
    return r
  })
  // reads the network, so it does not go through route(): that would hold a transaction open while waiting
  let last = 0
  app.route({ method: 'POST', url: '/api/rates/refresh', schema: { tags: [tag], summary: 'Read the sources now' }, handler: async (req) => {
    const user = req.user ?? fail('يرجى تسجيل الدخول', 'Please sign in', 401); need(user, write)
    if (Date.now() - last < 10_000) fail('حُدثت الأسعار قبل لحظات', 'The rates were refreshed a moment ago', 429)
    last = Date.now()
    return refresh((fn) => transact(user, fn))
  } })
}
