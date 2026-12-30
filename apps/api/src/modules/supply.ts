import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, can, fail, fourEyes, list, need, nextNumber, one, r2, route, sum, today, zDate, zId, zList, zPrice, zQty, type Ctx, type Num } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { inventoryAccount, post, type Line } from '../ledger.ts'
import { parseScan } from '../barcode.ts'
import { blockedSite, freeLots, issue, lockStock, lotFor, lotsByCode, relocate, stockIn, takeLots, transitSite, type BinQty, type LotQty } from '../stock.ts'
import { createProduction } from './manufacturing.ts'
import { notify } from './comms.ts'
import { consumeAllocation, releaseAllocations, saveOrder, shipOrder, zCode } from './trade.ts'

const unique = (ids: number[]) => { if (new Set(ids).size !== ids.length) fail('منتج مكرر', 'Duplicate product') }
const goodsOnly = async (sql: Tx, ids: number[]) => { if ((await sql`select 1 from products where id = any(${ids}) and (type = 'service' or not active)`).length) fail('الأصناف المخزنية النشطة فقط', 'Only active stocked products are allowed') }

// ───────────── Purchase requisitions ─────────────
const zPr = z.object({
  date: zDate.default(today), required_date: zDate.nullish(), warehouse_id: zId, department_id: zId.nullish(), reason: z.string().max(500).nullish(),
  lines: z.array(z.object({ product_id: zId, qty: zQty, supplier_id: zId.nullish(), price: zPrice.nullish() })).min(1).max(500),
})
export async function savePr({ sql, user }: Ctx, b: z.output<typeof zPr>, id?: number, more: Row = {}) {
  unique(b.lines.map((l) => l.product_id))
  const head = { date: b.date, required_date: b.required_date ?? null, warehouse_id: b.warehouse_id, department_id: b.department_id ?? null, reason: b.reason ?? null }
  let r: Row
  if (id) {
    const cur = await one(sql, sql`select * from requisitions where id = ${id} for no key update`)
    if (!['draft', 'pending', 'rejected'].includes(cur.status)) fail('لا يُعدّل الطلب بعد اعتماده', 'A requisition cannot be edited after approval')
    r = (await sql`update requisitions set ${sql({ ...head, status: 'draft', approved_by: null })} where id = ${id} returning *`)[0]!
    await sql`delete from requisition_lines where requisition_id = ${id}`
  } else r = (await sql`insert into requisitions ${sql({ ...head, ...more, number: await nextNumber(sql, 'PR', b.date), created_by: user.id })} returning *`)[0]!
  await sql`insert into requisition_lines ${sql(b.lines.map((l) => ({ requisition_id: r.id, product_id: l.product_id, qty: l.qty, supplier_id: l.supplier_id ?? null, price: l.price ?? null })))}`
  return r
}
const prView = (sql: Tx) => sql`select r.id, r.number, r.date, r.required_date, r.warehouse_id, r.department_id, r.origin, r.reason, r.created_by, w.name as warehouse, d.name as department, u.name as creator, a.name as approver, x.items, x.ordered_pct,
  case when r.status = 'approved' and x.open = 0 then 'ordered' else r.status end as status
  from requisitions r join warehouses w on w.id = r.warehouse_id left join departments d on d.id = r.department_id left join users u on u.id = r.created_by left join users a on a.id = r.approved_by
  cross join lateral (select count(*)::int as items, round(100 * sum(ordered_qty / qty) / count(*), 0) as ordered_pct, count(*) filter (where ordered_qty < qty)::int as open from requisition_progress where requisition_id = r.id) x`

// ───────────── Stock transfer orders ─────────────
const zSto = z.object({
  date: zDate.default(today), expected_date: zDate.nullish(), from_id: zId, to_id: zId, priority: z.coerce.number().int().min(1).max(9).default(5), notes: z.string().max(1000).nullish(),
  lines: z.array(z.object({ product_id: zId, qty: zQty })).min(1).max(500),
})
export async function saveTransfer({ sql, user }: Ctx, b: z.output<typeof zSto>, id?: number, origin = 'manual') {
  if (b.from_id === b.to_id) fail('اختر موقعين مختلفين', 'Choose two different sites')
  unique(b.lines.map((l) => l.product_id))
  await goodsOnly(sql, b.lines.map((l) => l.product_id))
  const head = { date: b.date, expected_date: b.expected_date ?? null, from_id: b.from_id, to_id: b.to_id, priority: b.priority, notes: b.notes ?? null }
  let t: Row
  if (id) {
    const cur = await lockTransfer(sql, id)
    if (cur.status === 'confirmed') return amendTransfer(sql, cur, b)
    if (cur.status !== 'draft') fail('الأمر مغلق ولا يمكن تعديله', 'The transfer is closed and cannot be changed')
    t = (await sql`update transfers set ${sql(head)} where id = ${id} returning *`)[0]!
    await sql`delete from transfer_lines where transfer_id = ${id}`
  } else t = (await sql`insert into transfers ${sql({ ...head, origin, number: await nextNumber(sql, 'STO', b.date), created_by: user.id })} returning *`)[0]!
  await sql`insert into transfer_lines ${sql(b.lines.map((l) => ({ transfer_id: t.id, product_id: l.product_id, qty: l.qty })))}`
  return t
}
const closeTransfer = (sql: Tx, id: number) => sql`update transfers set status = 'done' where id = ${id} and status = 'confirmed' and not exists (select 1 from transfer_lines where transfer_id = ${id} and received_qty + damaged_qty + lost_qty < qty)`
/** After confirmation: dates, priority and quantities, never below what has left. */
async function amendTransfer(sql: Tx, t: Row, b: z.output<typeof zSto>) {
  if (b.from_id !== t.from_id || b.to_id !== t.to_id || b.date !== t.date) fail('الموقعان والتاريخ لا تتغير بعد التأكيد؛ ألغِ الأمر وأنشئ غيره', 'Sites and date are fixed once confirmed; cancel it and create another')
  const all = await stoLines(sql, t.id)
  const wave = (l: Row) => { if (l.wave_id) fail(`${l.sku}: الكمية ضمن موجة صرف مفتوحة؛ أكملها أو ألغها أولاً`, `${l.sku} is in an open picking wave; finish or cancel it first`) }
  for (const l of all.filter((x) => !b.lines.some((y) => y.product_id === x.product_id))) {
    if (D(l.shipped_qty).gt(0)) fail(`${l.sku}: شُحن منه ولا يُحذف`, `${l.sku} was shipped and cannot be removed`)
    wave(l)
    await sql`delete from transfer_lines where id = ${l.id}`
  }
  for (const l of b.lines) {
    const cur = all.find((x) => x.product_id === l.product_id)
    if (!cur) { await sql`insert into transfer_lines ${sql({ transfer_id: t.id, product_id: l.product_id, qty: l.qty })}`; continue }
    if (D(l.qty).eq(cur.qty)) continue
    if (D(l.qty).lt(cur.shipped_qty)) fail(`${cur.sku}: شُحن ${D(cur.shipped_qty)}؛ لا تقل الكمية عنه`, `${cur.sku}: ${D(cur.shipped_qty)} was shipped; the quantity cannot go below it`)
    const room = D(l.qty).minus(cur.shipped_qty)
    if (cur.allocation_id && room.lt(cur.allocated)) {
      wave(cur)
      await (room.gt(0) ? sql`update allocations set qty = ${room.toString()} where id = ${cur.allocation_id}` : sql`delete from allocations where id = ${cur.allocation_id}`)
    }
    await sql`update transfer_lines set qty = ${l.qty} where id = ${cur.id}`
  }
  await sql`update transfers set ${sql({ expected_date: b.expected_date ?? null, priority: b.priority, notes: b.notes ?? null })} where id = ${t.id}`
  await closeTransfer(sql, t.id)
  return one(sql, sql`select * from transfers where id = ${t.id}`)
}
const lockTransfer = (sql: Tx, id: number) => one(sql, sql`select * from transfers where id = ${id} for no key update`)
const stoView = (sql: Tx) => sql`select t.*, f.name as from_site, d.name as to_site, u.name as creator, x.items, x.qty, x.shipped, x.in_transit, case when t.status = 'confirmed' and x.in_transit > 0 then 'in_transit' else t.status end as state
  from transfers t join warehouses f on f.id = t.from_id join warehouses d on d.id = t.to_id left join users u on u.id = t.created_by
  cross join lateral (select count(*)::int as items, sum(qty) as qty, sum(shipped_qty) as shipped, sum(shipped_qty - received_qty - damaged_qty - lost_qty) as in_transit from transfer_lines where transfer_id = t.id) x`
const stoLines = (sql: Tx, id: number) => sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom, p.type, p.track_lots, p.track_serials, a.id as allocation_id, coalesce(a.qty, 0) as allocated, a.wave_id, coalesce(b.qty, 0) as on_hand,
  (select string_agg(t.code || coalesce(' (' || t.expiry_date || ')', ''), ', ') from transfer_lots x join lots t on t.id = x.lot_id where x.line_id = l.id and x.qty > 0) as lots
  from transfer_lines l join transfers t on t.id = l.transfer_id join products p on p.id = l.product_id left join allocations a on a.transfer_line_id = l.id left join stock_balances b on b.product_id = l.product_id and b.warehouse_id = t.from_id where l.transfer_id = ${id} order by l.product_id`

type StoShip = { date: string; lines?: { line_id: number; qty: string; pick?: ({ code: string; qty: Num } | LotQty)[]; bins?: BinQty[] }[] }
/** Goods leave the source and are on the road: they stay on our books, in the transit site. */
export async function shipTransfer(ctx: Ctx, id: number, b: StoShip, wave?: number) {
  const { sql } = ctx
  const t = await lockTransfer(sql, id)
  if (t.status !== 'confirmed') fail('يجب تأكيد أمر النقل أولاً', 'The transfer must be confirmed first')
  const all = await stoLines(sql, id)
  const todo = choose(all, b.lines, (l) => D(l.qty).minus(l.shipped_qty))
  const inWave = todo.find((l) => l.wave_id && l.wave_id !== wave)
  if (inWave) fail(`${inWave.sku}: الكمية ضمن موجة صرف مفتوحة؛ اشحن من الموجة`, `${inWave.sku} is in an open picking wave; ship it from the wave`)
  const transit = await transitSite(sql)
  await lockStock(ctx, todo.map((l) => l.product_id), [t.from_id, transit])
  for (const l of todo) {
    const lots = l.track_lots && l.pick?.length ? ('code' in l.pick[0] ? await lotsByCode(sql, l.product_id, l.pick) : l.pick as LotQty[]) : undefined
    const r = await relocate(ctx, { product: l.product_id, warehouse: t.from_id, to: transit, date: b.date, source: ['transfer', id], qty: l.take, own: l.allocated, wave, lots, bins: l.bins })
    for (const x of r.lots) await sql`insert into transfer_lots values (${l.id}, ${x.lot_id}, ${String(x.qty)}) on conflict (line_id, lot_id) do update set qty = transfer_lots.qty + excluded.qty`
    if (l.allocation_id) await consumeAllocation(sql, l.allocation_id, l.take)
    await sql`update transfer_lines set shipped_qty = shipped_qty + ${l.take.toString()} where id = ${l.id}`
  }
  return t
}
function choose(all: readonly Row[], wanted: { line_id: number; qty: string; [k: string]: any }[] | undefined, open: (l: Row) => ReturnType<typeof D>): Row[] {
  if (!wanted) {
    const rest = all.filter((l) => open(l).gt(0)).map((l) => ({ ...l, take: open(l) }))
    return rest.length ? rest : fail('لا توجد كميات متبقية', 'Nothing left to process')
  }
  unique(wanted.map((w) => w.line_id))
  return [...wanted].map((w) => {
    const l = all.find((x) => x.id === w.line_id) ?? fail('سطر لا ينتمي للمستند', 'Line does not belong to this document')
    if (D(w.qty).gt(open(l))) fail(`${l.sku}: الكمية ${D(w.qty)} تتجاوز المتبقي ${open(l)}`, `${l.sku}: quantity ${D(w.qty)} exceeds the open ${open(l)}`)
    return { ...l, ...w, take: D(w.qty) } as Row
  }).sort((a, b) => a.product_id - b.product_id)
}

export const zReceive = z.object({ date: zDate.default(today), lines: z.array(z.object({ line_id: zId, qty: zPrice.default('0'), damaged_qty: zPrice.default('0'), lost_qty: zPrice.default('0'),
  codes: z.object({ good: z.array(zCode).max(1000).optional(), damaged: z.array(zCode).max(1000).optional(), lost: z.array(zCode).max(1000).optional() }).optional() })).min(1).optional() })
export async function receiveTransfer(ctx: Ctx, id: number, b: z.output<typeof zReceive>) {
  const { sql } = ctx
  const t = await lockTransfer(sql, id)
  if (t.status !== 'confirmed') fail('أمر النقل غير مفتوح', 'The transfer is not open')
  const open = (l: Row) => D(l.shipped_qty).minus(l.received_qty).minus(l.damaged_qty).minus(l.lost_qty)
  const all = await stoLines(sql, id)
  const totals = b.lines?.map((l) => ({ ...l, good: l.qty, damaged: l.damaged_qty, lost: l.lost_qty, qty: sum([l.qty, l.damaged_qty, l.lost_qty]).toString() })).filter((l) => D(l.qty).gt(0))
  if (totals?.some((l) => D(l.lost).gt(0))) need(ctx.user, 'inventory:approve') // writing off a shortage is not the receiver's call
  const todo = choose(all, totals, open)
  if (!todo.length) fail('لا توجد كميات مستلمة', 'Nothing to receive')
  const transit = await transitSite(sql), blocked = todo.some((l) => D(l.damaged).gt(0)) ? await blockedSite(sql, t.to_id) : null
  await lockStock(ctx, todo.map((l) => l.product_id), [transit, t.to_id, ...(blocked ? [blocked] : [])])
  const gl: Line[] = []
  for (const l of todo) {
    const good = l.good === undefined ? l.take : D(l.good), damaged = D(l.damaged), lost = D(l.lost)
    for (const [part, to, state] of [[good, t.to_id, 'good'], [damaged, blocked, 'damaged'], [lost, null, 'lost']] as const) {
      if (part.lte(0)) continue
      let lots: LotQty[] | undefined
      if (l.track_lots) {
        // exactly the batches this transfer put on the road
        const road = await sql`select x.lot_id, x.qty from transfer_lots x join lots t on t.id = x.lot_id where line_id = ${l.id} and qty > 0 order by t.expiry_date nulls last, t.id`, codes = l.codes?.[state]
        const named = codes?.length ? await lotsByCode(sql, l.product_id, codes) : null
        if (named && (!sum(named.map((x) => x.qty)).eq(part) || named.some((x) => D(road.find((y) => y.lot_id === x.lot_id)?.qty).lt(x.qty)))) fail(`${l.sku}: الأرقام المحددة لا تطابق ما شُحن أو لا تساوي الكمية`, `${l.sku}: the chosen numbers were not shipped or do not add up`)
        if (l.track_serials && !named && !sum(road.map((x) => x.qty)).eq(part)) fail(`${l.sku}: حدّد الأرقام التسلسلية لكل حالة`, `${l.sku}: say which serial numbers are in which state`)
        lots = named ?? takeLots(road, part) ?? fail('تشغيلات النقل غير مكتملة', 'Transfer batches are incomplete')
        for (const x of lots) await sql`update transfer_lots set qty = qty - ${String(x.qty)} where line_id = ${l.id} and lot_id = ${x.lot_id}`
      }
      const m = { product: l.product_id, warehouse: transit, date: b.date, source: ['transfer', id] as [string, number], qty: part, lots, expired: true }
      if (to) await relocate(ctx, { ...m, to })
      else {
        const { value } = await issue(ctx, m)
        gl.push({ account: 'transit_loss', amount: value }, { account: inventoryAccount(l.type), amount: value.neg() })
      }
    }
    await sql`update transfer_lines set received_qty = received_qty + ${good.toString()}, damaged_qty = damaged_qty + ${damaged.toString()}, lost_qty = lost_qty + ${lost.toString()} where id = ${l.id}`
  }
  if (gl.length) await post(ctx, { date: b.date, memo: `عجز بالطريق ${t.number}`, source: ['transfer', id], lines: gl })
  await closeTransfer(sql, id)
  return one(sql, sql`select * from transfers where id = ${id}`)
}

// ───────────── Allocation ─────────────
const zAllocate = z.object({ warehouse_id: zId, strategy: z.enum(['priority', 'fair']).default('priority'), until: zDate.nullish(), type: z.enum(['all', 'sale', 'transfer', 'reservation']).default('all'), order_id: zId.nullish(), transfer_id: zId.nullish(), reservation_id: zId.nullish() })
type Alloc = z.output<typeof zAllocate>
const demand = (sql: Tx, b: Alloc) => sql`select * from (
  select 'sale' as type, o.id as doc_id, o.number, p.name as party, o.priority, o.expected_date, l.id as line_id, l.product_id, l.qty - l.moved_qty as open, coalesce(a.qty, 0) as allocated, a.wave_id, exists (select 1 from delivery_lines dl join deliveries dv on dv.id = dl.delivery_id where dl.order_line_id = l.id and dv.status = 'open') as on_delivery
    from orders o join partners p on p.id = o.partner_id join order_lines l on l.order_id = o.id join products x on x.id = l.product_id left join allocations a on a.order_line_id = l.id
    where o.side = 'sale' and o.status = 'confirmed' and o.warehouse_id = ${b.warehouse_id} and x.type <> 'service' and l.moved_qty < l.qty
  union all
  select 'transfer', t.id, t.number, w.name, t.priority, t.expected_date, l.id, l.product_id, l.qty - l.shipped_qty, coalesce(a.qty, 0), a.wave_id, false
    from transfers t join warehouses w on w.id = t.to_id join transfer_lines l on l.transfer_id = t.id left join allocations a on a.transfer_line_id = l.id
    where t.status = 'confirmed' and t.from_id = ${b.warehouse_id} and l.shipped_qty < l.qty
  union all
  select 'reservation', r.id, r.number, coalesce(r.recipient, c.name, j.name, m.number, o.number, w.name), r.priority, r.need_date, l.id, l.product_id, l.qty - l.issued_qty, coalesce(a.qty, 0), null, false
    from reservations r join reservation_lines l on l.reservation_id = r.id left join allocations a on a.reservation_line_id = l.id left join cost_centers c on c.id = r.cost_center_id left join projects j on j.id = r.project_id
    left join production_orders m on m.id = r.production_id left join work_orders o on o.id = r.work_order_id left join warehouses w on w.id = r.to_warehouse_id
    where r.status = 'open' and r.warehouse_id = ${b.warehouse_id} and not l.closed and l.issued_qty < l.qty) d
  where ${b.type === 'all' ? sql`true` : sql`d.type = ${b.type}`} and ${b.until ? sql`(d.expected_date is null or d.expected_date <= ${b.until})` : sql`true`}
    and ${b.order_id ? sql`d.type = 'sale' and d.doc_id = ${b.order_id}` : b.transfer_id ? sql`d.type = 'transfer' and d.doc_id = ${b.transfer_id}` : b.reservation_id ? sql`d.type = 'reservation' and d.doc_id = ${b.reservation_id}` : sql`true`}
  order by d.priority, d.expected_date nulls last, d.type, d.line_id`

/** Splits scarce stock in proportion to demand, whole units first; what rounding leaves goes to the first in line. */
export function fairShare(available: Num, wants: Num[]): ReturnType<typeof D>[] {
  const total = sum(wants), have = D(available)
  if (total.lte(have)) return wants.map((w) => D(w))
  const places = wants.every((w) => D(w).isInteger()) ? 0 : 4
  const out = wants.map((w) => have.times(w).div(total).toDecimalPlaces(places, 1))
  let rest = have.minus(sum(out))
  for (let i = 0; i < out.length && rest.gt(0); i++) {
    const room = D(wants[i]!).minus(out[i]!), add = [room, rest, places ? rest : D(1)].reduce((a, x) => (x.lt(a) ? x : a))
    out[i] = out[i]!.plus(add); rest = rest.minus(add)
  }
  return out
}

/** Promises free, unexpired stock of one site to its open demand. Safe to run repeatedly. */
export async function allocate(ctx: Ctx, b: Alloc) {
  const { sql } = ctx
  const docs = await demand(sql, b)
  const ids = (type: string) => [...new Set(docs.filter((d) => d.type === type).map((d) => d.doc_id as number))]
  await sql`select id from orders where id = any(${ids('sale')}) order by id for no key update`
  await sql`select id from transfers where id = any(${ids('transfer')}) order by id for no key update`
  await sql`select id from reservations where id = any(${ids('reservation')}) order by id for no key update`
  const products = [...new Set(docs.map((d) => d.product_id as number))]
  await lockStock(ctx, products, [b.warehouse_id])
  const rows = (await demand(sql, b)).filter((d) => !d.wave_id && products.includes(d.product_id) && D(d.open).gt(d.allocated)) // re-read under lock
  let total = D(0), short = D(0)
  for (const product of products) {
    const want = rows.filter((d) => d.product_id === product)
    if (!want.length) continue
    const [s] = await sql`select b.qty - coalesce((select sum(qty) from allocations where product_id = b.product_id and warehouse_id = b.warehouse_id), 0)
      - case when p.track_lots then coalesce((select sum(x.qty) from lot_balances x join lots l on l.id = x.lot_id where l.product_id = b.product_id and x.warehouse_id = b.warehouse_id and l.expiry_date < ${today()}), 0) else 0 end as free
      from stock_balances b join products p on p.id = b.product_id where b.product_id = ${product} and b.warehouse_id = ${b.warehouse_id}`
    let free = D(s!.free).lt(0) ? D(0) : D(s!.free)
    const needs = want.map((d) => D(d.open).minus(d.allocated))
    const give = b.strategy === 'fair' ? fairShare(free, needs) : needs.map((n) => { const q = n.lt(free) ? n : free; free = free.minus(q); return q })
    for (const [i, d] of want.entries()) {
      const q = give[i]!
      short = short.plus(needs[i]!.minus(q))
      if (q.lte(0)) continue
      total = total.plus(q)
      const col = d.type === 'sale' ? 'order_line_id' : d.type === 'transfer' ? 'transfer_line_id' : 'reservation_line_id'
      await sql`insert into allocations ${sql({ [col]: d.line_id, product_id: product, warehouse_id: b.warehouse_id, qty: q.toString() })} on conflict (${sql(col)}) do update set qty = allocations.qty + excluded.qty`
    }
  }
  return { allocated: total.toString(), short: short.toString() }
}

// ───────────── Waves ─────────────
const zWave = zAllocate.extend({ date: zDate.default(today), max_documents: z.coerce.number().int().min(1).max(500).default(50) })
/** A wave collects allocated demand and tells pickers what to take, from which shelf and batch. */
async function createWave(ctx: Ctx, b: z.output<typeof zWave>) {
  const { sql, user } = ctx
  await allocate(ctx, b)
  const ready = (await demand(sql, b)).filter((d) => d.type !== 'reservation' && !d.wave_id && !d.on_delivery && D(d.allocated).gt(0)) // goods on an open delivery leave with it, reserved goods with their reservation
  const docs = [...new Set(ready.map((d) => `${d.type}${d.doc_id}`))].slice(0, b.max_documents)
  const lines = ready.filter((d) => docs.includes(`${d.type}${d.doc_id}`)).sort((x, y) => x.product_id - y.product_id)
  if (!lines.length) fail('لا يوجد طلب مؤكد له رصيد متاح في هذا الموقع', 'No confirmed demand with available stock at this site')
  const [w] = await sql`insert into waves ${sql({ number: await nextNumber(sql, 'WV', b.date), date: b.date, warehouse_id: b.warehouse_id, created_by: user.id })} returning *`
  for (const d of lines) {
    const col = d.type === 'sale' ? 'order_line_id' : 'transfer_line_id'
    await sql`update allocations set wave_id = ${w!.id} where ${sql(col)} = ${d.line_id}`
    const [p] = await sql`select sku, name, track_lots from products where id = ${d.product_id}`
    const lots = p!.track_lots ? takeLots(await freeLots(sql, d.product_id, b.warehouse_id, { date: b.date }), d.allocated) ?? fail(`${p!.sku} ${p!.name}: التشغيلات الصالحة لا تكفي`, `${p!.sku}: not enough unexpired batches`) : [{ lot_id: null, qty: d.allocated }]
    for (const l of lots) for (const b2 of await pickFrom(sql, w!.warehouse_id, d.product_id, l.lot_id, l.qty)) await sql`insert into wave_lines ${sql({ wave_id: w!.id, [col]: d.line_id, product_id: d.product_id, lot_id: l.lot_id, bin_id: b2.bin_id, qty: b2.qty })}`
  }
  return w!
}
/** Splits a pick over the bins that hold the goods, in walking order; whatever is in no bin is picked from the floor. */
async function pickFrom(sql: Tx, site: number, product: number, lot: number | null, qty: Num): Promise<{ bin_id: number | null; qty: string }[]> {
  const bins = await sql`select b.bin_id, b.qty - coalesce((select sum(l.qty) from wave_lines l join waves w on w.id = l.wave_id where w.status = 'open' and l.bin_id = b.bin_id and l.product_id = b.product_id and l.lot_id is not distinct from b.lot_id), 0) as qty
    from bin_balances b join bins k on k.id = b.bin_id where k.warehouse_id = ${site} and b.product_id = ${product} and b.lot_id is not distinct from ${lot} and b.qty > 0 order by k.seq, k.code`
  let left = D(qty)
  const out: { bin_id: number | null; qty: string }[] = []
  for (const b of bins) { const q = left.lt(b.qty) ? left : D(b.qty); if (q.gt(0)) { out.push({ bin_id: b.bin_id, qty: q.toString() }); left = left.minus(q) } }
  if (left.gt(0)) out.push({ bin_id: null, qty: left.toString() })
  return out
}
const openWave = async (sql: Tx, id: number) => {
  const w = await one(sql, sql`select * from waves where id = ${id} for no key update`)
  return w.status === 'open' ? w : fail('الموجة ليست مفتوحة', 'The wave is not open')
}
/** One click after picking: every delivery and transfer in the wave is posted, or none is. */
async function shipWave(ctx: Ctx, id: number, date: string) {
  const { sql } = ctx
  const w = await openWave(sql, id)
  const lines = await sql`select w.*, o.order_id, t.transfer_id from wave_lines w left join order_lines o on o.id = w.order_line_id left join transfer_lines t on t.id = w.transfer_line_id where wave_id = ${id} order by w.id`
  const left = lines.filter((l) => l.picked_qty === null).length
  if (left) fail(`بقي ${left} سطراً لم يُؤكد التقاطه`, `${left} lines are not confirmed as picked`)
  const picked = lines.filter((l) => D(l.picked_qty).gt(0))
  if (!picked.length) fail('لم تُلتقط أي كمية؛ ألغِ الموجة', 'Nothing was picked; cancel the wave instead')
  const ids = (k: string) => [...new Set(picked.map((l) => l[k] as number | null).filter((x) => x !== null))].sort((a, b) => a - b)
  const orders = ids('order_id'), transfers = ids('transfer_id')
  await sql`select id from orders where id = any(${orders}) order by id for no key update`
  await sql`select id from transfers where id = any(${transfers}) order by id for no key update`
  await lockStock(ctx, picked.map((l) => l.product_id), [w.warehouse_id, ...(transfers.length ? [await transitSite(sql)] : [])])
  const group = (key: string, doc: number, line: string) => [...Map.groupBy(picked.filter((l) => l[key] === doc), (l) => l[line] as number)].map(([k, ls]) => ({
    order_line_id: k, line_id: k, qty: sum(ls.map((l) => l.picked_qty)).toString(), pick: [...Map.groupBy(ls.filter((l) => l.lot_id), (l) => l.lot_id as number)].map(([lot_id, x]) => ({ lot_id, qty: sum(x.map((l) => l.picked_qty)).toString() })),
    bins: ls.filter((l) => l.bin_id).map((l) => ({ bin_id: l.bin_id as number, lot_id: l.lot_id as number | null, qty: l.picked_qty as string })),
  }))
  const created: string[] = []
  for (const o of orders) created.push((await shipOrder(ctx, 'sale', o, { date, lines: group('order_id', o, 'order_line_id') }, id)).number)
  for (const t of transfers) created.push((await shipTransfer(ctx, t, { date, lines: group('transfer_id', t, 'transfer_line_id') }, id)).number)
  await sql`delete from allocations where wave_id = ${id}` // short picks go back to free stock
  await sql`update waves set status = 'done' where id = ${id}`
  return { created }
}

// ───────────── Planning ─────────────
/** Exponential smoothing over weekly sales, oldest first; weeks before the first sale do not count. */
export function smooth(weeks: number[], alpha = 0.3): number {
  const from = weeks.findIndex((x) => x > 0)
  if (from < 0) return 0
  const w = weeks.slice(from), head = w.slice(0, 4)
  return Math.max(0, w.reduce((f, x) => alpha * x + (1 - alpha) * f, head.reduce((a, b) => a + b, 0) / head.length))
}
const WEEKS = 13
const zPlan = z.object({ warehouse_id: zId.optional(), cover_days: z.coerce.number().int().min(1).max(365).default(14), safety_days: z.coerce.number().int().min(0).max(180).default(3) })

/** Per-site replenishment: stores pull from their depot, depots from suppliers or production. */
export async function plan(sql: Tx, q: z.output<typeof zPlan>): Promise<Row[]> {
  const [sites, products, balances, limits, reserved, incoming, sales] = await Promise.all([
    sql`select id, code, name, source_id from warehouses where active and kind in ('depot','warehouse','store') order by id`,
    sql`select p.*, b.id as bom_id, v.name as supplier from products p left join boms b on b.product_id = p.id and b.active and b.kind = 'make' left join partners v on v.id = p.supplier_id where p.active and p.type <> 'service'`,
    sql`select product_id, warehouse_id, qty as v from stock_balances where qty > 0`,
    sql`select * from site_products`,
    sql`select product_id, warehouse_id, sum(v) as v from (
      select l.product_id, o.warehouse_id, l.qty - l.moved_qty as v from order_lines l join orders o on o.id = l.order_id where o.side = 'sale' and o.status = 'confirmed'
      union all select c.product_id, m.warehouse_id, c.qty from production_components c join production_orders m on m.id = c.production_id where m.status = 'draft'
      union all select l.product_id, t.from_id, l.qty - l.shipped_qty from transfer_lines l join transfers t on t.id = l.transfer_id where t.status in ('draft','confirmed')
      union all select l.product_id, r.warehouse_id, l.qty - l.issued_qty from reservation_lines l join reservations r on r.id = l.reservation_id where r.status = 'open' and not l.closed) x group by 1, 2`,
    sql`select product_id, warehouse_id, sum(v) as v from (
      select l.product_id, o.warehouse_id, l.qty - l.moved_qty as v from order_lines l join orders o on o.id = l.order_id where o.side = 'purchase' and o.status in ('draft','pending','confirmed')
      union all select m.product_id, m.warehouse_id, m.qty from production_orders m where m.status in ('draft','issued')
      union all select l.product_id, r.warehouse_id, l.qty - l.ordered_qty from requisition_progress l join requisitions r on r.id = l.requisition_id where r.status in ('draft','pending','approved')
      union all select l.product_id, t.to_id, l.qty - l.received_qty - l.damaged_qty - l.lost_qty from transfer_lines l join transfers t on t.id = l.transfer_id where t.status in ('draft','confirmed')
      union all select l.product_id, r.to_warehouse_id, l.qty - l.issued_qty from reservation_lines l join reservations r on r.id = l.reservation_id where r.status = 'open' and r.purpose = 'transfer' and not l.closed) x group by 1, 2`,
    sql`select m.product_id, case when h.kind = 'van' then h.source_id else m.warehouse_id end as warehouse_id, ${WEEKS - 1} - (${today()}::date - m.date) / 7 as week, -sum(m.qty)::float as v from stock_moves m join shipments s on m.source_type = 'shipment' and s.id = m.source_id join warehouses h on h.id = m.warehouse_id
      where s.kind in ('delivery','sale_return','reversal') and m.date > ${today()}::date - ${WEEKS * 7}::int and m.date <= ${today()} group by 1, 2, 3`,
  ])
  const key = (p: number, w: number) => `${p}|${w}`
  const map = (rows: readonly Row[]) => new Map(rows.map((r) => [key(r.product_id, r.warehouse_id), r]))
  const [bal, lim, res, inc] = [balances, limits, reserved, incoming].map(map) as [Map<string, Row>, Map<string, Row>, Map<string, Row>, Map<string, Row>]
  const weekly = new Map<string, number[]>()
  for (const r of sales) { const k = key(r.product_id, r.warehouse_id); if (!weekly.has(k)) weekly.set(k, Array(WEEKS).fill(0)); weekly.get(k)![r.week] = Math.max(0, r.v) }
  const byId = new Map(sites.map((s) => [s.id as number, s]))
  const depth = (s: Row): number => { const up = byId.get(s.source_id); return up ? 1 + depth(up) : 0 }
  const pulled = new Map<string, ReturnType<typeof D>>(), pulledWeekly = new Map<string, number>()
  const out: Row[] = []
  for (const s of [...sites].sort((a, b) => depth(b) - depth(a) || a.id - b.id)) for (const p of products) {
    const k = key(p.id, s.id), l = lim.get(k), dependent = pulled.get(k) ?? D(0)
    const forecast = smooth(weekly.get(k) ?? []) + (pulledWeekly.get(k) ?? 0), source = byId.get(s.source_id)
    if (source && forecast) { const up = key(p.id, source.id); pulledWeekly.set(up, (pulledWeekly.get(up) ?? 0) + forecast) }
    const position = D(bal.get(k)?.v).plus(inc.get(k)?.v ?? 0).minus(res.get(k)?.v ?? 0).minus(dependent)
    if (!l && !forecast && position.gte(0)) continue
    const daily = D(forecast.toFixed(6)).div(7), days = p.lead_time_days + q.safety_days
    const max = (a: ReturnType<typeof D>, b: Num) => (a.gt(b) ? a : D(b))
    const reorder = max(daily.times(days), l?.min_qty ?? 0), target = max(max(daily.times(days + q.cover_days), l?.max_qty ?? 0), reorder)
    if (position.gt(reorder) || (position.eq(reorder) && !position.isNeg() && reorder.isZero()) || target.lte(position)) continue
    const qty = target.minus(position).div(p.pack_qty).ceil().times(p.pack_qty)
    if (qty.lte(0)) continue
    if (source) { const up = key(p.id, source.id); pulled.set(up, (pulled.get(up) ?? D(0)).plus(qty)) }
    out.push({
      warehouse_id: s.id, warehouse: s.name, product_id: p.id, sku: p.sku, product: p.name, uom: p.uom, on_hand: String(bal.get(k)?.v ?? 0), reserved: String(res.get(k)?.v ?? 0), incoming: String(inc.get(k)?.v ?? 0), dependent: dependent.toString(),
      forecast_week: D(forecast.toFixed(2)).toString(), reorder: reorder.toDecimalPlaces(2).toString(), target: target.toDecimalPlaces(2).toString(), qty: qty.toString(),
      action: source ? 'move' : p.bom_id ? 'make' : 'buy', source_id: source?.id ?? null, source: source?.name ?? p.supplier ?? null, supplier_id: p.supplier_id, lead_time_days: p.lead_time_days,
    })
  }
  return out
}

// ───────────── Knock-down kits ─────────────
const zKd = z.object({ direction: z.enum(['assemble', 'disassemble']), product_id: zId, warehouse_id: zId, qty: zQty, date: zDate.default(today), picks: z.array(zCode.extend({ product_id: zId })).max(1000).optional() }) // picks: which serial numbers or batches are used up
/** CKD/SKD: opens a kit into its parts, or builds one from parts, carrying the exact cost across. */
async function runKd(ctx: Ctx, b: z.output<typeof zKd>) {
  const { sql, user } = ctx
  const [bom] = await sql`select b.*, p.sku, p.type, p.track_lots, p.track_serials, p.shelf_life_days from boms b join products p on p.id = b.product_id where b.product_id = ${b.product_id} and b.active`
  if (!bom) fail('لا توجد قائمة مكونات لهذا الصنف', 'This item has no list of parts')
  if (bom!.kind === 'make' && b.direction === 'assemble') fail('هذا منتج مصنّع؛ استخدم أمر إنتاج', 'This is a manufactured product; use a production order')
  const parts = await sql`select l.product_id, p.type, p.sku, p.track_lots, p.track_serials, p.shelf_life_days, p.purchase_price, round(sum(l.qty) * ${b.qty}::numeric / ${bom!.output_qty}::numeric, 4) as qty from bom_lines l join products p on p.id = l.product_id where bom_id = ${bom!.id} group by p.id, l.product_id order by l.product_id`
  if (parts.some((p) => D(p.qty).lte(0))) fail('الكمية أصغر من أن تُجزأ', 'The quantity is too small to split')
  const number = await nextNumber(sql, 'KD', b.date)
  const [doc] = await sql`insert into kd_orders ${sql({ number, date: b.date, direction: b.direction, product_id: b.product_id, bom_id: bom!.id, warehouse_id: b.warehouse_id, qty: b.qty, created_by: user.id })} returning *`
  await lockStock(ctx, [b.product_id, ...parts.map((p) => p.product_id)], [b.warehouse_id])
  const at = { warehouse: b.warehouse_id, date: b.date, source: ['kd', doc!.id] as [string, number] }
  const gl: Line[] = []
  let value = D(0)
  const chosen = async (product: number) => { const x = b.picks?.filter((k) => k.product_id === product); return x?.length ? lotsByCode(sql, product, x) : undefined }
  const newLot = async (p: Row, product: number, qty: Num, expiry: string | null) => (p.track_serials ? fail(`${p.sku}: الأطقم لا تدعم الأصناف ذات الأرقام التسلسلية كناتج`, `${p.sku}: a kit cannot produce serial-numbered items`) : p.track_lots ? [{ lot_id: (await lotFor(sql, product, number, expiry ?? (p.shelf_life_days ? addDays(b.date, p.shelf_life_days) : null))).id as number, qty }] : [])
  const oldest = async (lots: LotQty[]) => (await sql`select min(expiry_date)::text as d from lots where id = any(${lots.map((l) => l.lot_id)})`)[0]!.d as string | null
  if (b.direction === 'disassemble') {
    const kit = await issue(ctx, { ...at, product: b.product_id, qty: b.qty, lots: await chosen(b.product_id) })
    value = kit.value
    gl.push({ account: inventoryAccount(bom!.type), amount: value.neg() })
    // cost follows the parts' purchase prices; the last part takes the remainder so nothing is lost to rounding
    const priced = parts.every((p) => D(p.purchase_price).gt(0)), weight = parts.map((p) => D(p.qty).times(priced ? p.purchase_price : 1)), whole = sum(weight), expiry = await oldest(kit.lots)
    let rest = value
    for (const [i, p] of parts.entries()) {
      const v = i === parts.length - 1 ? rest : r2(value.times(weight[i]!).div(whole))
      rest = rest.minus(v)
      await stockIn(ctx, { ...at, product: p.product_id, qty: p.qty, value: v, lots: await newLot(p, p.product_id, p.qty, expiry) })
      await sql`insert into kd_lines ${sql({ kd_id: doc!.id, product_id: p.product_id, qty: p.qty, value: v.toFixed(2) })}`
      gl.push({ account: inventoryAccount(p.type), amount: v })
    }
  } else {
    const used: LotQty[] = []
    for (const p of parts) {
      const r = await issue(ctx, { ...at, product: p.product_id, qty: p.qty, lots: await chosen(p.product_id) })
      value = value.plus(r.value); used.push(...r.lots)
      await sql`insert into kd_lines ${sql({ kd_id: doc!.id, product_id: p.product_id, qty: p.qty, value: r.value.toFixed(2) })}`
      gl.push({ account: inventoryAccount(p.type), amount: r.value.neg() })
    }
    await stockIn(ctx, { ...at, product: b.product_id, qty: b.qty, value, lots: await newLot(bom!, b.product_id, b.qty, await oldest(used)) }) // a kit expires with its first part
    gl.push({ account: inventoryAccount(bom!.type), amount: value })
  }
  await post(ctx, { date: b.date, memo: `${b.direction === 'assemble' ? 'تجميع' : 'تفكيك'} طقم ${number}`, source: ['kd', doc!.id], lines: gl })
  return (await sql`update kd_orders set value = ${value.toFixed(2)} where id = ${doc!.id} returning *`)[0]
}

// ───────────── Routes ─────────────
export function supplyRoutes(app: FastifyInstance) {
  const tag = 'Supply chain', read = 'inventory:read', write = 'inventory:write'

  // Purchase requisitions
  route(app, { method: 'GET', url: '/requisitions', perm: 'purchase:read', tag, summary: 'Purchase requisitions', query: zList }, ({ sql, query }) => list(sql, prView(sql), query, { search: ['number', 'warehouse', 'department', 'reason'], filters: ['status', 'origin', 'warehouse_id'] }))
  route(app, { method: 'GET', url: '/requisitions/:id', perm: 'purchase:read', tag, summary: 'Requisition with its purchase orders' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select * from (${prView(sql)}) x where id = ${id}`)),
    lines: await sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom, coalesce(l.supplier_id, p.supplier_id) as supplier_id, v.name as supplier from requisition_progress l join products p on p.id = l.product_id left join partners v on v.id = coalesce(l.supplier_id, p.supplier_id) where requisition_id = ${id} order by l.id`,
    orders: await sql`select o.id, o.number, o.status, o.total, o.currency, p.name as partner from orders o join partners p on p.id = o.partner_id where o.requisition_id = ${id} order by o.id`,
  }))
  const requester = (c: Ctx) => { if (!can(c.user, 'purchase:write') && !can(c.user, write)) need(c.user, 'purchase:write') } // storekeepers may ask, buyers decide
  route(app, { method: 'POST', url: '/requisitions', perm: 'purchase:read', tag, summary: 'Create requisition', body: zPr }, (c) => { requester(c); return savePr(c, c.body) })
  route(app, { method: 'PUT', url: '/requisitions/:id', perm: 'purchase:read', tag, summary: 'Edit before approval; it has to be submitted again', body: zPr }, (c) => { requester(c); return savePr(c, c.body, c.id) })
  const step = (name: string, from: string[], to: string, perm: string, summary: string) =>
    route(app, { method: 'POST', url: `/requisitions/:id/${name}`, perm, tag, summary }, async (c) => {
      const r = await one(c.sql, c.sql`select * from requisitions where id = ${c.id} for no key update`)
      if (!from.includes(r.status)) fail('حالة الطلب لا تسمح بهذا', 'Not possible in the current status')
      if (perm === 'purchase:read') requester(c)
      if (name === 'approve') await fourEyes(c, r.created_by)
      if (name === 'submit') await notify(c, { perm: 'purchase:approve', ar: `طلب الشراء ${r.number} ينتظر الاعتماد`, en: `Requisition ${r.number} is waiting for approval`, link: `/requisitions/${c.id}` })
      return (await c.sql`update requisitions set status = ${to}, approved_by = ${['approve', 'reject'].includes(name) ? c.user.id : r.approved_by} where id = ${c.id} returning *`)[0]
    })
  step('submit', ['draft'], 'pending', 'purchase:read', 'Submit for approval')
  step('approve', ['pending'], 'approved', 'purchase:approve', 'Approve requisition')
  step('reject', ['pending'], 'rejected', 'purchase:approve', 'Reject requisition')
  step('cancel', ['draft', 'pending', 'approved'], 'cancelled', 'purchase:write', 'Cancel what is not ordered yet')
  route(app, { method: 'POST', url: '/requisitions/:id/order', perm: 'purchase:write', tag, summary: 'Create one draft purchase order per supplier', body: z.object({ date: zDate.default(today), lines: z.array(z.object({ line_id: zId, qty: zQty, supplier_id: zId.nullish() })).min(1).optional() }) }, async (c) => {
    const { sql, id, body: b } = c
    const r = await one(sql, sql`select * from requisitions where id = ${id} for no key update`)
    if (r.status !== 'approved') fail('يجب اعتماد الطلب أولاً', 'The requisition must be approved first')
    const all = await sql`select l.*, p.sku, coalesce(l.supplier_id, p.supplier_id) as vendor from requisition_progress l join products p on p.id = l.product_id where requisition_id = ${id} order by l.id`
    const todo: Row[] = choose(all, b.lines, (l) => D(l.qty).minus(l.ordered_qty)).map((l) => ({ ...l, vendor: b.lines?.find((x) => x.line_id === l.id)?.supplier_id ?? l.vendor }))
    const orphan = todo.filter((l) => !l.vendor)
    if (orphan.length) fail(`حدّد مورداً لـ: ${orphan.map((l) => l.sku).join('، ')}`, `Choose a supplier for: ${orphan.map((l) => l.sku).join(', ')}`)
    const created: Row[] = []
    for (const [vendor, lines] of Map.groupBy(todo, (l) => l.vendor as number)) {
      const o = await saveOrder(c, 'purchase', { partner_id: vendor, warehouse_id: r.warehouse_id, date: b.date, expected_date: r.required_date && r.required_date >= b.date ? r.required_date : null, notes: r.number, lines: lines.map((l) => ({ product_id: l.product_id, qty: l.take.toString(), price: l.price })) })
      await sql`update orders set requisition_id = ${id} where id = ${o.id}`
      created.push({ id: o.id, number: o.number })
    }
    return { created }
  })

  // Stock transfer orders
  route(app, { method: 'GET', url: '/transfers', perm: read, tag, summary: 'Stock transfer orders', query: zList }, ({ sql, query }) => list(sql, stoView(sql), query, { search: ['number', 'from_site', 'to_site', 'notes'], filters: ['state', 'from_id', 'to_id', 'origin'] }))
  route(app, { method: 'GET', url: '/transfers/:id', perm: read, tag, summary: 'Transfer with lines' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select * from (${stoView(sql)}) x where id = ${id}`)), lines: await stoLines(sql, id),
    moves: await sql`select m.id, m.date, m.qty, m.value, p.sku, p.name as product, p.name_en as product_en, w.name as warehouse from stock_moves m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id where m.source_type = 'transfer' and m.source_id = ${id} order by m.id`,
  }))
  route(app, { method: 'POST', url: '/transfers', perm: write, tag, summary: 'Create transfer order', body: zSto }, (c) => saveTransfer(c, c.body))
  route(app, { method: 'PUT', url: '/transfers/:id', perm: write, tag, summary: 'Change transfer: anything on a draft; dates and unshipped quantities after that', body: zSto }, (c) => saveTransfer(c, c.body, c.id))
  route(app, { method: 'POST', url: '/transfers/:id/confirm', perm: write, tag, summary: 'Confirm transfer' }, async ({ sql, id }) => {
    const [t] = await sql`update transfers set status = 'confirmed' where id = ${id} and status = 'draft' returning *`
    return t ?? fail('الأمر ليس مسودة', 'The transfer is not a draft')
  })
  route(app, { method: 'POST', url: '/transfers/:id/ship', perm: write, tag, summary: 'Ship from the source site', body: z.object({ date: zDate.default(today), lines: z.array(z.object({ line_id: zId, qty: zQty, pick: z.array(zCode).max(1000).optional() })).min(1).optional() }) }, (c) => shipTransfer(c, c.id, c.body))
  route(app, { method: 'POST', url: '/transfers/:id/receive', perm: write, tag, summary: 'Receive: good, damaged and missing quantities', body: zReceive }, (c) => receiveTransfer(c, c.id, c.body))
  route(app, { method: 'POST', url: '/transfers/:id/cancel', perm: write, tag, summary: 'Cancel, or close the unshipped remainder' }, async ({ sql, id }) => {
    const t = await lockTransfer(sql, id)
    if (!['draft', 'confirmed'].includes(t.status)) fail('لا يمكن إلغاء هذا الأمر', 'This transfer cannot be cancelled')
    const [x] = await sql`select sum(shipped_qty) as shipped, sum(shipped_qty - received_qty - damaged_qty - lost_qty) as road from transfer_lines where transfer_id = ${id}`
    if (D(x!.road).gt(0)) fail('توجد بضاعة بالطريق؛ استلمها أولاً', 'Goods are still on the road; receive them first')
    await releaseAllocations(sql, sql`a.transfer_line_id in (select id from transfer_lines where transfer_id = ${id})`)
    return (await sql`update transfers set status = ${D(x!.shipped).gt(0) ? 'done' : 'cancelled'} where id = ${id} returning *`)[0]
  })

  // Allocation
  route(app, { method: 'GET', url: '/allocations', perm: read, tag, summary: 'Open demand of a site and the stock promised to it', query: z.object({ warehouse_id: zId }) }, async ({ sql, query: q }) =>
    sql`select d.*, p.sku, p.name as product, p.name_en as product_en, p.uom, w.number as wave, coalesce(b.qty, 0) as on_hand, coalesce(b.qty, 0) - coalesce((select sum(qty) from allocations where product_id = d.product_id and warehouse_id = ${q.warehouse_id}), 0) as free
      from (${demand(sql, zAllocate.parse({ warehouse_id: q.warehouse_id }))}) d join products p on p.id = d.product_id left join waves w on w.id = d.wave_id left join stock_balances b on b.product_id = d.product_id and b.warehouse_id = ${q.warehouse_id} order by d.priority, d.expected_date nulls last, d.number, p.sku`)
  route(app, { method: 'POST', url: '/allocations/run', perm: write, tag, summary: 'Allocate free stock to open demand', body: zAllocate }, (c) => allocate(c, c.body))
  route(app, { method: 'POST', url: '/allocations/release', perm: write, tag, summary: 'Give promised stock back', body: z.object({ order_id: zId.nullish(), transfer_id: zId.nullish(), reservation_id: zId.nullish() }).refine((b) => b.order_id || b.transfer_id || b.reservation_id, 'order_id, transfer_id or reservation_id is required') }, ({ sql, body: b }) =>
    releaseAllocations(sql, b.order_id ? sql`a.order_line_id in (select id from order_lines where order_id = ${b.order_id})` : b.transfer_id ? sql`a.transfer_line_id in (select id from transfer_lines where transfer_id = ${b.transfer_id})` : sql`a.reservation_line_id in (select id from reservation_lines where reservation_id = ${b.reservation_id!})`))

  // Store distribution (push)
  const zSplit = z.object({ warehouse_id: zId, product_id: zId, qty: zQty, method: z.enum(['need', 'sales', 'equal']).default('need') })
  const split = async (sql: Tx, b: z.output<typeof zSplit>) => {
    const sites = await sql`select w.id, w.name, coalesce(b.qty, 0) as on_hand from warehouses w left join stock_balances b on b.warehouse_id = w.id and b.product_id = ${b.product_id} where w.source_id = ${b.warehouse_id} and w.active and w.kind in ('depot','warehouse','store') order by w.id`
    if (!sites.length) fail('لا توجد مواقع يغذيها هذا المستودع؛ حدّد «يُغذّى من» في بيانات المواقع', 'No sites are supplied by this depot; set "Supplied from" on the sites')
    const p = await one(sql, sql`select type, pack_qty from products where id = ${b.product_id}`)
    if (p.type === 'service') fail('الخدمات لا تُخزّن', 'Services are not stocked')
    const rows = b.method === 'equal' ? [] : await sql`select m.warehouse_id, -sum(m.qty) as v from stock_moves m join shipments s on m.source_type = 'shipment' and s.id = m.source_id where m.product_id = ${b.product_id} and s.kind in ('delivery','sale_return','reversal') and m.date > ${today()}::date - 91 group by 1`
    const needs = b.method === 'need' ? await plan(sql, zPlan.parse({})) : []
    const weight = sites.map((s) => {
      const v = b.method === 'equal' ? D(1) : b.method === 'sales' ? D(rows.find((r) => r.warehouse_id === s.id)?.v) : D(needs.find((n) => n.warehouse_id === s.id && n.product_id === b.product_id)?.qty)
      return v.lt(0) ? D(0) : v
    })
    const total = sum(weight)
    if (total.isZero()) fail(b.method === 'need' ? 'لا يوجد احتياج محسوب في المواقع؛ جرّب التوزيع بالتساوي' : 'لا توجد مبيعات سابقة للقياس عليها؛ جرّب التوزيع بالتساوي', 'Nothing to base the split on; try an equal split')
    // share in whole packs; a need-based split never sends more than is needed
    const packs = D(b.qty).div(p.pack_qty).floor(), capped = b.method === 'need' && total.div(p.pack_qty).lt(packs) ? total.div(p.pack_qty) : packs
    const scaled = weight.map((w) => w.times(capped).div(total).toDecimalPlaces(8)), shares = scaled.map((w) => w.floor())
    let left = capped.minus(sum(shares)).round()
    for (const [i] of scaled.map((w, i) => [i, w.minus(shares[i]!)] as const).sort((x, y) => y[1].cmp(x[1]))) if (left.gt(0) && weight[i]!.gt(0)) { shares[i] = shares[i]!.plus(1); left = left.minus(1) }
    return sites.map((s, i) => ({ id: s.id, site: s.name, on_hand: s.on_hand, basis: weight[i]!.toString(), qty: shares[i]!.times(p.pack_qty).toString() }))
  }
  route(app, { method: 'GET', url: '/distribution', perm: read, tag, summary: 'Preview a split of depot stock across its sites', query: zSplit }, ({ sql, query }) => split(sql, query))
  route(app, { method: 'POST', url: '/distribution', perm: write, tag, summary: 'Create one draft transfer per site', body: z.object({ warehouse_id: zId, product_id: zId, sites: z.array(z.object({ id: zId, qty: zQty })).min(1) }) }, async (c) => {
    const created: string[] = []
    for (const s of c.body.sites) created.push((await saveTransfer(c, zSto.parse({ from_id: c.body.warehouse_id, to_id: s.id, lines: [{ product_id: c.body.product_id, qty: s.qty }] }), undefined, 'allocation')).number)
    return { created }
  })

  // Waves
  route(app, { method: 'GET', url: '/waves', perm: read, tag, summary: 'Picking waves', query: zList }, ({ sql, query }) =>
    list(sql, sql`select w.*, s.name as warehouse, u.name as creator, x.* from waves w join warehouses s on s.id = w.warehouse_id left join users u on u.id = w.created_by
      cross join lateral (select count(*)::int as lines, count(picked_qty)::int as picked, round(100.0 * count(picked_qty) / greatest(count(*), 1)) as progress, sum(qty) as qty from wave_lines where wave_id = w.id) x`, query, { search: ['number', 'warehouse'], filters: ['status', 'warehouse_id'] }))
  route(app, { method: 'GET', url: '/waves/:id', perm: read, tag, summary: 'Pick list in walking order' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select w.*, s.name as warehouse from waves w join warehouses s on s.id = w.warehouse_id where w.id = ${id}`)),
    lines: await sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom, p.barcode, t.code as lot, t.expiry_date, coalesce(bn.code, sp.bin) as bin, p.track_serials, a.name as assignee, coalesce(o.number, tr.number) as document, coalesce(pa.name, d.name) as party, u.name as picker
      from wave_lines l join waves w on w.id = l.wave_id join products p on p.id = l.product_id left join lots t on t.id = l.lot_id left join site_products sp on sp.product_id = l.product_id and sp.warehouse_id = w.warehouse_id
      left join order_lines ol on ol.id = l.order_line_id left join orders o on o.id = ol.order_id left join partners pa on pa.id = o.partner_id left join transfer_lines tl on tl.id = l.transfer_line_id left join transfers tr on tr.id = tl.transfer_id left join warehouses d on d.id = tr.to_id
      left join users u on u.id = l.picked_by left join users a on a.id = l.assigned_to left join bins bn on bn.id = l.bin_id where l.wave_id = ${id} order by bn.seq nulls last, bn.code, sp.bin nulls last, p.sku, l.id`,
    shipments: await sql`select number, date, order_id from shipments where wave_id = ${id} order by id`,
  }))
  route(app, { method: 'POST', url: '/waves', perm: write, tag, summary: 'Allocate and release a wave', body: zWave }, (c) => createWave(c, c.body))
  route(app, { method: 'POST', url: '/waves/:id/pick', perm: write, tag, summary: 'Confirm picked quantities', body: z.object({ lines: z.array(z.object({ id: zId, qty: zPrice, lot: z.string().trim().min(1).max(60).nullish() })).min(1) }) }, async (c) => {
    const { sql, id, body, user } = c
    const w = await openWave(sql, id)
    for (const l of body.lines) {
      const [r] = await sql`select l.qty, l.product_id, l.lot_id, l.assigned_to, p.sku, t.code as lot, a.name as assignee from wave_lines l join products p on p.id = l.product_id left join lots t on t.id = l.lot_id left join users a on a.id = l.assigned_to where l.id = ${l.id} and wave_id = ${id}`
      if (!r) fail('سطر لا ينتمي للموجة', 'Line does not belong to this wave')
      if (D(l.qty).gt(r!.qty)) fail(`${r!.sku}: الملتقط أكبر من المطلوب ${D(r!.qty)}`, `${r!.sku}: picked more than the required ${D(r!.qty)}`)
      if (r!.assigned_to && r!.assigned_to !== user.id && !can(user, 'inventory:approve')) fail(`${r!.sku}: مسند إلى ${r!.assignee}`, `${r!.sku} is assigned to ${r!.assignee}`, 403)
      if (l.lot && r!.lot_id && l.lot !== r!.lot) {
        // the picker took another box or serial number than the one suggested
        await lockStock(c, [r!.product_id], [w.warehouse_id])
        const [x] = await lotsByCode(sql, r!.product_id, [{ code: l.lot, qty: r!.qty }]), free = (await freeLots(sql, r!.product_id, w.warehouse_id, { date: w.date, wave: id })).find((f) => f.id === x!.lot_id)
        const [mine] = await sql`select coalesce(sum(qty), 0) as q from wave_lines where wave_id = ${id} and lot_id = ${x!.lot_id} and id <> ${l.id}`
        if (D(free?.qty).minus(mine!.q).lt(r!.qty)) fail(`${r!.sku}: ‏${l.lot} غير متاح أو محجوز أو منتهي الصلاحية`, `${r!.sku}: ${l.lot} is not available, reserved or expired`)
        await sql`update wave_lines set lot_id = ${x!.lot_id}, bin_id = null where id = ${l.id}`
      }
      await sql`update wave_lines set picked_qty = ${l.qty}, picked_by = ${user.id}, picked_at = now() where id = ${l.id}`
    }
  })
  route(app, { method: 'POST', url: '/waves/:id/ship', perm: write, tag, summary: 'Post all deliveries and transfers of the wave', body: z.object({ date: zDate.default(today) }) }, (c) => shipWave(c, c.id, c.body.date))
  route(app, { method: 'POST', url: '/waves/:id/cancel', perm: write, tag, summary: 'Cancel; stock stays allocated' }, async ({ sql, id }) => {
    await openWave(sql, id)
    await sql`update allocations set wave_id = null where wave_id = ${id}`
    return (await sql`update waves set status = 'cancelled' where id = ${id} returning *`)[0]
  })

  // Planning
  route(app, { method: 'GET', url: '/planning', perm: read, tag, summary: 'Replenishment plan per site', query: zPlan }, async ({ sql, query: q }) => (await plan(sql, q)).filter((r) => !q.warehouse_id || r.warehouse_id === q.warehouse_id))
  route(app, { method: 'POST', url: '/planning/run', perm: write, tag, summary: 'Turn the plan into transfers, requisitions and production orders', body: zPlan }, async (c) => {
    const { sql, body: b } = c
    await sql`select pg_advisory_xact_lock(4712)` // shared with MRP: two planners must not order twice
    const rows = (await plan(sql, b)).filter((r) => !b.warehouse_id || r.warehouse_id === b.warehouse_id)
    const created: string[] = [], skipped: string[] = [], line = (r: Row) => ({ product_id: r.product_id, qty: r.qty as string })
    for (const [, g] of Map.groupBy(rows.filter((r) => r.action === 'move'), (r) => r.warehouse_id))
      created.push((await saveTransfer(c, zSto.parse({ from_id: g[0]!.source_id, to_id: g[0]!.warehouse_id, expected_date: addDays(today(), 2), lines: g.map(line) }), undefined, 'planning')).number)
    for (const [site, g] of Map.groupBy(rows.filter((r) => r.action === 'buy'), (r) => r.warehouse_id))
      created.push((await savePr(c, zPr.parse({ warehouse_id: site, required_date: addDays(today(), Math.max(...g.map((r) => r.lead_time_days))), reason: 'خطة التجديد', lines: g.map((r) => ({ ...line(r), supplier_id: r.supplier_id })) }), undefined, { origin: 'planning', status: 'pending' })).number)
    for (const r of rows.filter((x) => x.action === 'make')) {
      if (can(c.user, 'manufacturing:write')) created.push((await createProduction(c, { product_id: r.product_id, warehouse_id: r.warehouse_id, qty: r.qty, date: today(), due_date: addDays(today(), r.lead_time_days) })).number)
      else skipped.push(r.sku)
    }
    return { created, skipped }
  })

  // Knock-down kits
  route(app, { method: 'GET', url: '/kd', perm: read, tag, summary: 'Kit assembly and disassembly', query: zList }, ({ sql, query }) =>
    list(sql, sql`select k.*, p.sku, p.name as product, p.name_en as product_en, w.name as warehouse, (select json_agg(json_build_object('product', c.name, 'uom', c.uom, 'qty', l.qty::text, 'value', l.value::text) order by l.id) from kd_lines l join products c on c.id = l.product_id where kd_id = k.id) as lines
      from kd_orders k join products p on p.id = k.product_id join warehouses w on w.id = k.warehouse_id`, query, { search: ['number', 'sku', 'product'], filters: ['direction'] }))
  route(app, { method: 'POST', url: '/kd', perm: write, tag, summary: 'Assemble or disassemble a kit', body: zKd }, (c) => runKd(c, c.body))

  // Scanning
  route(app, { method: 'GET', url: '/scan', perm: read, tag, summary: 'Resolve a UPC/EAN/GS1 scan to product, batch and stock', query: z.object({ code: z.string().min(1).max(200) }) }, async ({ sql, query: q }) => {
    const s = parseScan(q.code)
    const [p] = await sql`select p.id, p.sku, p.name, p.name_en, p.uom, p.type, p.track_lots, p.track_serials, p.shelf_life_days, x.factor, x.scanned_uom from (
      select id as product_id, 1::numeric as factor, uom as scanned_uom, 1 as o from products where norm_barcode(barcode) = norm_barcode(${s.code})
      union all select product_id, factor, uom, 2 from product_barcodes where norm_barcode(code) = norm_barcode(${s.code})
      union all select id, 1, uom, 3 from products where upper(sku) = upper(${s.code})
      union all select product_id, 1, '', 4 from lots l where l.code = ${s.code} and exists (select 1 from products where id = l.product_id and track_serials)) x join products p on p.id = x.product_id where p.active order by x.o limit 1`
    if (!p) fail(`لا يوجد صنف بالباركود ${s.code}`, `No product with barcode ${s.code}`, 404)
    const serial = p!.track_serials && !s.lot ? (await sql`select code from lots where product_id = ${p!.id} and code = ${s.code}`)[0]?.code : null
    return { ...p, code: s.code, lot: s.lot ?? serial ?? null, expiry_date: s.expiry ?? null, qty: D(p!.factor).times(s.count ?? 1).toString(),
      stock: await sql`select w.id, w.name as warehouse, w.kind, b.qty, sp.bin from stock_balances b join warehouses w on w.id = b.warehouse_id left join site_products sp on sp.warehouse_id = w.id and sp.product_id = b.product_id where b.product_id = ${p!.id} and b.qty > 0 order by w.id` }
  })

  // Analysis
  route(app, { method: 'GET', url: '/supply/suppliers', perm: 'purchase:read', tag, summary: 'Supplier scorecard (last 12 months)' }, ({ sql }) =>
    sql`with r as (select o.partner_id, o.id as order_id, o.date as ordered, o.expected_date, s.date as received, sum(l.qty) as qty, sum(l.damaged_qty) as damaged from shipments s join orders o on o.id = s.order_id join shipment_lines l on l.shipment_id = s.id where s.kind = 'receipt' and s.date > ${today()}::date - 365 group by o.id, s.id)
      select p.id, p.code, p.name, count(distinct r.order_id)::int as orders, round(avg(r.received - r.ordered), 1) as lead_days,
        round(100.0 * count(*) filter (where r.received <= r.expected_date) / nullif(count(r.expected_date), 0), 1) as on_time_pct, round(100 * sum(r.damaged) / sum(r.qty), 2) as damage_pct,
        (select round(100 * sum(moved_qty) / sum(qty), 1) from order_lines l join orders o on o.id = l.order_id where o.partner_id = p.id and o.side = 'purchase' and o.status in ('confirmed','done') and o.date > ${today()}::date - 365) as fill_pct,
        (select round(100 * sum(returned_qty) / nullif(sum(moved_qty), 0), 2) from order_lines l join orders o on o.id = l.order_id where o.partner_id = p.id and o.side = 'purchase' and o.date > ${today()}::date - 365) as return_pct
      from r join partners p on p.id = r.partner_id group by p.id order by orders desc, p.code`)
  route(app, { method: 'GET', url: '/supply/abc', perm: read, tag, summary: 'ABC (sales value) and XYZ (demand stability), last 6 months' }, async ({ sql }) => {
    const rows = await sql`select p.id, p.sku, p.name, sum(l.net * i.rate * s.sign) as value, sum(l.qty * s.sign) as qty, (select json_agg(v) from (select coalesce(sum(l2.qty * case i2.kind when 'credit' then -1 else 1 end), 0)::float as v from generate_series(0, 5) g left join (invoice_lines l2 join invoices i2 on i2.id = l2.invoice_id and i2.side = 'sale') on l2.product_id = p.id and i2.date > ${today()}::date - (g + 1) * 30 and i2.date <= ${today()}::date - g * 30 group by g) m) as months
      from invoice_lines l join invoices i on i.id = l.invoice_id cross join lateral (select case i.kind when 'credit' then -1 else 1 end as sign) s join products p on p.id = l.product_id where i.side = 'sale' and p.type <> 'service' and i.date > ${today()}::date - 180 group by p.id having sum(l.net * i.rate * s.sign) > 0 order by value desc`
    const total = sum(rows.map((r) => r.value))
    let run = D(0)
    return rows.map(({ months, ...r }) => {
      const before = run.div(total)
      run = run.plus(r.value)
      const m = months as number[], avg = m.reduce((a, b) => a + b, 0) / m.length, cv = avg > 0 ? Math.sqrt(m.reduce((a, b) => a + (b - avg) ** 2, 0) / m.length) / avg : 9
      return { ...r, value: D(r.value).toFixed(2), share: D(r.value).div(total).times(100).toFixed(1), cumulative: run.div(total).times(100).toFixed(1), abc: before.lt(0.8) ? 'A' : before.lt(0.95) ? 'B' : 'C', xyz: cv <= 0.5 ? 'X' : cv <= 1 ? 'Y' : 'Z' }
    })
  })
}
