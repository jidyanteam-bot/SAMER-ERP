import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, list, need, nextNumber, one, route, today, zDate, zId, zList, zPrice, zSigned, type Ctx, type Num } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { blockedSite, lockStock, relocate, type LotQty } from '../stock.ts'

// ISO 2859-1, single sampling, normal inspection, general level II: [largest lot, sample size, accept number] with the arrows resolved
const AQL: Record<string, [number, number, number][]> = {
  '1': [[150, 13, 0], [500, 50, 1], [1200, 80, 2], [3200, 125, 3], [10000, 200, 5], [35000, 315, 7], [150000, 500, 10], [500000, 800, 14], [Infinity, 1250, 21]],
  '2.5': [[50, 5, 0], [150, 20, 1], [280, 32, 2], [500, 50, 3], [1200, 80, 5], [3200, 125, 7], [10000, 200, 10], [35000, 315, 14], [Infinity, 500, 21]],
  '4': [[25, 3, 0], [90, 13, 1], [150, 20, 2], [280, 32, 3], [500, 50, 5], [1200, 80, 7], [3200, 125, 10], [10000, 200, 14], [Infinity, 315, 21]],
}
/** How many units to look at and how many of them may fail. */
export function sampleFor(plan: { sampling: string; sample_value: Num }, lot: Num): { size: string; accept: number } {
  const n = D(lot)
  const cap = (x: ReturnType<typeof D>) => (x.gt(n) ? n : x).toString()
  if (plan.sampling === 'fixed') return { size: cap(D(plan.sample_value)), accept: 0 }
  if (plan.sampling === 'percent') return { size: cap(n.times(plan.sample_value).div(100).ceil()), accept: 0 }
  if (plan.sampling === 'aql') {
    const [, size, accept] = AQL[D(plan.sample_value).toString()]!.find(([max]) => n.lte(max))!
    return { size: cap(D(size)), accept: n.lt(size) ? 0 : accept } // a lot smaller than its sample is checked in full
  }
  return { size: n.toString(), accept: 0 }
}

export const planFor = async (sql: Tx, product: number, stage: 'receipt' | 'production', supplier: number | null): Promise<Row | undefined> =>
  (await sql`select * from quality_plans where product_id = ${product} and stage = ${stage} and active and (supplier_id is null or supplier_id = ${supplier}) order by supplier_id nulls last limit 1`)[0]

/** Sets goods that just arrived aside until someone has inspected them. The caller has locked stock at the site and its blocked site. */
export async function holdForInspection(ctx: Ctx, plan: Row, m: { product: number; warehouse: number; date: string; source: [string, number]; partner?: number | null; qty: Num; lots: LotQty[] }) {
  const { sql } = ctx
  if (D(m.qty).lte(0)) return
  const checks = await sql`select name, kind, min, max, unit from quality_checks where plan_id = ${plan.id} order by id`
  await relocate(ctx, { product: m.product, warehouse: m.warehouse, to: await blockedSite(sql, m.warehouse), date: m.date, source: m.source, qty: m.qty, expired: true, ...(m.lots.length && { lots: m.lots }) })
  // one inspection per batch; serial numbers of one delivery are one lot in the statistical sense, but each must be decided on its own
  for (const l of m.lots.length ? m.lots : [{ lot_id: null, qty: m.qty }]) {
    const s = sampleFor(plan as any, l.qty)
    const [i] = await sql`insert into inspections ${sql({ number: await nextNumber(sql, 'QC', m.date), date: m.date, stage: plan.stage, source_type: m.source[0], source_id: m.source[1], product_id: m.product, lot_id: l.lot_id, warehouse_id: m.warehouse, partner_id: m.partner ?? null, plan_id: plan.id, qty: String(l.qty), sample_size: s.size, accept_number: s.accept })} returning id`
    if (checks.length) await sql`insert into inspection_results ${sql(checks.map((c) => ({ ...c, inspection_id: i!.id })) as any)}`
  }
}

const zPlan = z.object({
  product_id: zId, supplier_id: zId.nullish(), stage: z.enum(['receipt', 'production']).default('receipt'), sampling: z.enum(['all', 'fixed', 'percent', 'aql']).default('all'), sample_value: zPrice.default('0'), active: z.boolean().default(true),
  lines: z.array(z.object({ name: z.string().trim().min(1).max(200), kind: z.enum(['measure', 'pass']).default('pass'), min: zSigned.nullish(), max: zSigned.nullish(), unit: z.string().max(30).nullish() })).min(1).max(50),
})
async function savePlan({ sql }: Ctx, b: z.output<typeof zPlan>, id?: number) {
  const p = await one(sql, sql`select type from products where id = ${b.product_id}`)
  if (p.type === 'service') fail('الخدمات لا تُفحص مخزنياً', 'Services have no stock to inspect')
  if (b.sampling === 'aql' && !AQL[D(b.sample_value).toString()]) fail('مستويات AQL المتاحة: ‏1 و2.5 و4', 'Available AQL levels: 1, 2.5 and 4')
  if (b.sampling === 'percent' && D(b.sample_value).gt(100)) fail('النسبة أكبر من 100', 'Percentage exceeds 100')
  if (['fixed', 'percent'].includes(b.sampling) && D(b.sample_value).lte(0)) fail('حدّد حجم العينة', 'Enter the sample size')
  for (const l of b.lines) if (l.kind === 'measure' && l.min == null && l.max == null) fail(`${l.name}: حدّد الحد الأدنى أو الأعلى`, `${l.name}: enter a minimum or a maximum`)
  const { lines, ...head } = b
  const row = { ...head, supplier_id: b.supplier_id ?? null }
  const plan = id ? await one(sql, sql`update quality_plans set ${sql(row)} where id = ${id} returning *`) : (await sql`insert into quality_plans ${sql(row)} returning *`)[0]!
  await sql`delete from quality_checks where plan_id = ${plan.id}`
  await sql`insert into quality_checks ${sql(lines.map((l) => ({ plan_id: plan.id, name: l.name, kind: l.kind, min: l.kind === 'measure' ? l.min ?? null : null, max: l.kind === 'measure' ? l.max ?? null : null, unit: l.unit ?? null })))}`
  return plan
}

export function qualityRoutes(app: FastifyInstance) {
  const tag = 'Quality', read = 'inventory:read', write = 'inventory:write'
  route(app, { method: 'GET', url: '/quality/plans', perm: read, tag, summary: 'Inspection plans', query: zList }, ({ sql, query }) =>
    list(sql, sql`select q.*, p.sku, p.name as product, p.name_en as product_en, s.name as supplier, (select json_agg(json_build_object('name', c.name, 'kind', c.kind, 'min', c.min::text, 'max', c.max::text, 'unit', c.unit) order by c.id) from quality_checks c where plan_id = q.id) as lines
      from quality_plans q join products p on p.id = q.product_id left join partners s on s.id = q.supplier_id`, query, { search: ['sku', 'product', 'supplier'], filters: ['stage', 'product_id'] }))
  route(app, { method: 'POST', url: '/quality/plans', perm: 'inventory:approve', tag, summary: 'Create plan', body: zPlan }, (c) => savePlan(c, c.body))
  route(app, { method: 'PUT', url: '/quality/plans/:id', perm: 'inventory:approve', tag, summary: 'Change plan', body: zPlan }, (c) => savePlan(c, c.body, c.id))

  const view = (sql: Tx) => sql`select i.*, p.sku, p.name as product, p.name_en as product_en, p.uom, l.code as lot, w.name as warehouse, v.name as partner, u.name as inspector, coalesce(s.number, m.number) as document from inspections i join products p on p.id = i.product_id
    join warehouses w on w.id = i.warehouse_id left join lots l on l.id = i.lot_id left join partners v on v.id = i.partner_id left join users u on u.id = i.decided_by left join shipments s on i.source_type = 'shipment' and s.id = i.source_id left join production_orders m on i.source_type = 'production' and m.id = i.source_id`
  route(app, { method: 'GET', url: '/quality/inspections', perm: read, tag, summary: 'Inspections', query: zList }, ({ sql, query }) => list(sql, view(sql), query, { search: ['number', 'sku', 'product', 'lot', 'document', 'partner'], filters: ['status', 'warehouse_id', 'product_id'] }))
  route(app, { method: 'GET', url: '/quality/inspections/:id', perm: read, tag, summary: 'Inspection with its checks' }, async ({ sql, id }) => ({ ...(await one(sql, sql`select * from (${view(sql)}) x where id = ${id}`)), results: await sql`select * from inspection_results where inspection_id = ${id} order by id` }))
  route(app, {
    method: 'POST', url: '/quality/inspections/:id/decide', perm: write, tag, summary: 'Record results and release or reject the goods',
    body: z.object({ date: zDate.default(today), results: z.array(z.object({ id: zId, low: zSigned.nullish(), high: zSigned.nullish(), failed: z.coerce.number().int().min(0).default(0) })).max(50).default([]), accepted_qty: zPrice, notes: z.string().max(1000).nullish() }),
  }, async (c) => {
    const { sql, id, body: b, user } = c
    const i = await one(sql, sql`select * from inspections where id = ${id} for no key update`)
    if (i.status !== 'open') fail('سبق البت في هذا الفحص', 'This inspection is already decided')
    const checks = await sql`select * from inspection_results where inspection_id = ${id}`
    let defects = 0, out = false
    for (const k of checks) {
      const r = b.results.find((x) => x.id === k.id) ?? fail(`أدخل نتيجة «${k.name}»`, `Enter a result for "${k.name}"`)
      let ok = r.failed <= i.accept_number
      if (k.kind === 'measure') {
        if (r.low == null && r.high == null) fail(`أدخل قياس «${k.name}»`, `Enter a measurement for "${k.name}"`)
        const low = D(r.low ?? r.high!), high = D(r.high ?? r.low!)
        if (low.gt(high)) fail(`${k.name}: الأدنى أكبر من الأعلى`, `${k.name}: lowest reading is above the highest`)
        if (((k.min !== null && low.lt(k.min)) || (k.max !== null && high.gt(k.max))) && r.failed === 0) r.failed = 1 // at least the extreme reading is out of range
        ok = r.failed <= i.accept_number
      }
      if (D(r.failed).gt(D(i.sample_size).ceil())) fail(`${k.name}: المعيب أكبر من العينة`, `${k.name}: more defects than units sampled`)
      defects = Math.max(defects, r.failed)
      if (!ok) out = true
      await sql`update inspection_results set ${sql({ low: r.low ?? null, high: r.high ?? null, failed: r.failed, ok })} where id = ${k.id}`
    }
    const accepted = D(b.accepted_qty)
    if (accepted.gt(i.qty)) fail(`الكمية المقبولة أكبر من ${D(i.qty)}`, `Accepted quantity exceeds ${D(i.qty)}`)
    if (out && accepted.gt(0)) need(user, 'inventory:approve') // using goods that failed is a concession, not the inspector's call
    const status = accepted.isZero() ? 'rejected' : accepted.eq(i.qty) ? 'accepted' : 'partial'
    const blocked = await blockedSite(sql, i.warehouse_id)
    await lockStock(c, [i.product_id], [i.warehouse_id, blocked])
    if (accepted.gt(0)) await relocate(c, { product: i.product_id, warehouse: blocked, to: i.warehouse_id, date: b.date, source: ['inspection', id], qty: accepted, expired: true, inspection: true, ...(i.lot_id && { lots: [{ lot_id: i.lot_id, qty: accepted }] }) })
    return (await sql`update inspections set ${sql({ status, defects, accepted_qty: accepted.toString(), notes: b.notes ?? null, decided_by: user.id })}, decided_at = now() where id = ${id} returning *`)[0]
  })
}
