import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, can, fail, list, need, nextNumber, one, prorate, route, sum, today, zDate, zId, zList, zQty, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertFreeAccounts, inventoryAccount, post, type Line } from '../ledger.ts'
import { issue, lockStock, lotsByCode, relocate, stockIn, takeLots, type LotQty } from '../stock.ts'
import { allocate, savePr } from './supply.ts'
import { consumeAllocation, zCode } from './trade.ts'

export const PURPOSES = ['cost_center', 'project', 'production', 'maintenance', 'transfer'] as const
const target = {
  purpose: z.enum(PURPOSES), warehouse_id: zId, cost_center_id: zId.nullish(), project_id: zId.nullish(), production_id: zId.nullish(), work_order_id: zId.nullish(), to_warehouse_id: zId.nullish(), account_id: zId.nullish(),
  recipient: z.string().trim().max(200).nullish(),
}
const zReservation = z.object({
  ...target, date: zDate.default(today), need_date: zDate.nullish(), priority: z.coerce.number().int().min(1).max(9).default(5), notes: z.string().max(2000).nullish(),
  hold: z.boolean().default(true), // put free stock aside at once
  lines: z.array(z.object({ id: zId.nullish(), product_id: zId, qty: zQty, note: z.string().max(300).nullish(), closed: z.boolean().default(false) })).min(1).max(500),
})
const zIssueLine = z.object({ product_id: zId.nullish(), reservation_line_id: zId.nullish(), qty: zQty, pick: z.array(zCode).max(1000).nullish(), final: z.boolean().default(false) })
export const zGoodsIssue = z.object({ ...target, date: zDate.default(today), reason: z.string().max(500).nullish(), lines: z.array(zIssueLine).min(1).max(500) })
export const zFromReservation = z.object({ date: zDate.default(today), reason: z.string().max(500).nullish(), lines: z.array(zIssueLine).min(1).max(500).optional() })
export const zGiveBack = z.object({ date: zDate.default(today), reason: z.string().max(500).nullish(), lines: z.array(z.object({ line_id: zId, qty: zQty, pick: z.array(zCode).max(1000).nullish() })).min(1).optional() })
type Target = Row & { purpose: (typeof PURPOSES)[number]; warehouse_id: number }

const WANTS = ['inventory:write', 'manufacturing:write', 'assets:write', 'projects:write', 'purchase:write']
function mayReserve(c: Ctx) { if (!WANTS.some((p) => can(c.user, p))) need(c.user, 'inventory:write') }

/** Who the goods are for: checks that it can still take them, locks it, and keeps only the fields that belong to the purpose. */
async function targetOf(sql: Tx, b: Target, moving: boolean) {
  const keep = { purpose: b.purpose, warehouse_id: b.warehouse_id, cost_center_id: b.cost_center_id ?? null, project_id: b.project_id ?? null, production_id: null, work_order_id: null, to_warehouse_id: null, account_id: null, recipient: b.recipient || null } as Row
  let name = ''
  const must = (v: any, ar: string, en: string): number => v ?? fail(ar, en)
  if (b.purpose === 'cost_center') name = (await one(sql, sql`select name from cost_centers where id = ${must(b.cost_center_id, 'اختر مركز التكلفة', 'Choose the cost center')} and active`)).name
  if (b.purpose === 'project') { const p = await one(sql, sql`select name, status from projects where id = ${must(b.project_id, 'اختر المشروع', 'Choose the project')}`); if (!['planned', 'active'].includes(p.status)) fail('المشروع مغلق', 'The project is closed'); name = p.name }
  if (b.purpose === 'production') {
    const m = await one(sql, sql`select * from production_orders where id = ${must(b.production_id, 'اختر أمر الإنتاج', 'Choose the production order')} for no key update`)
    if (!['draft', 'issued'].includes(m.status)) fail('أمر الإنتاج مغلق', 'The production order is closed')
    if (moving && m.status !== 'issued') fail('اصرف مواد القائمة للأمر أولاً، ثم المواد الإضافية', "Issue the order's own materials first, then the extra ones")
    keep.production_id = m.id; name = m.number
  }
  if (b.purpose === 'maintenance') {
    const w = await one(sql, sql`select w.*, e.cost_center_id, e.name as equipment from work_orders w join equipment e on e.id = w.equipment_id where w.id = ${must(b.work_order_id, 'اختر أمر الصيانة', 'Choose the maintenance order')} for no key update of w`)
    if (w.status !== 'open') fail('أمر الصيانة مغلق', 'This work order is closed')
    keep.work_order_id = w.id; keep.cost_center_id = w.cost_center_id; name = `${w.number} ${w.equipment}`
  }
  if (b.purpose === 'transfer') {
    keep.to_warehouse_id = must(b.to_warehouse_id, 'اختر المستودع المستلم', 'Choose the receiving warehouse')
    if (keep.to_warehouse_id === b.warehouse_id) fail('اختر مستودعاً مختلفاً للتحويل إليه', 'Choose a different destination warehouse')
    name = (await one(sql, sql`select name from warehouses where id = ${keep.to_warehouse_id}`)).name
  }
  if (b.account_id && (b.purpose === 'cost_center' || b.purpose === 'project')) {
    await assertFreeAccounts(sql, [b.account_id], false)
    if ((await one(sql, sql`select type from accounts where id = ${b.account_id}`)).type !== 'expense') fail('اختر حساب مصروف', 'Choose an expense account')
    keep.account_id = b.account_id
  }
  await one(sql, sql`select 1 from warehouses where id = ${b.warehouse_id} and active`)
  return { keep, name }
}
const goods = async (sql: Tx, ids: number[]) => { if ((await sql`select 1 from products where id = any(${ids}) and type = 'service'`).length) fail('الخدمات لا تُخزّن', 'Services are not stocked') }
const lockReservation = (sql: Tx, id: number) => one(sql, sql`select * from reservations where id = ${id} for no key update`)

async function save(ctx: Ctx, b: z.output<typeof zReservation>, id?: number) {
  const { sql, user } = ctx
  mayReserve(ctx)
  await goods(sql, b.lines.map((l) => l.product_id))
  const need_date = b.need_date ?? b.date
  if (need_date < b.date) fail('تاريخ الاحتياج قبل تاريخ الحجز', 'The requirement date is before the reservation date')
  const { keep } = await targetOf(sql, b, false)
  const head = { ...keep, date: b.date, need_date, priority: b.priority, notes: b.notes || null }
  let r: Row
  if (!id) {
    r = (await sql`insert into reservations ${sql({ ...head, number: await nextNumber(sql, 'RES', b.date), created_by: user.id } as Row)} returning *`)[0]!
    await sql`insert into reservation_lines ${sql(b.lines.map((l) => ({ reservation_id: r.id, product_id: l.product_id, qty: l.qty, note: l.note || null, closed: false })))}`
  } else {
    const cur = await lockReservation(sql, id), old = await sql`select l.*, p.sku from reservation_lines l join products p on p.id = l.product_id where reservation_id = ${id}`
    if (cur.status !== 'open') fail('الحجز مغلق ولا يمكن تعديله', 'The reservation is closed and cannot be changed')
    const started = old.some((l) => D(l.issued_qty).gt(0))
    if (started && Object.keys(keep).some((k) => !['recipient', 'account_id'].includes(k) && (keep[k] ?? null) !== (cur[k] ?? null))) fail('صُرف جزء من الحجز؛ لا تتغير الجهة ولا المستودع', 'Part of the reservation was issued; its purpose and warehouse are fixed')
    if (cur.warehouse_id !== b.warehouse_id) await sql`delete from allocations where reservation_line_id = any(${old.map((l) => l.id)})`
    r = (await sql`update reservations set ${sql(head as Row)} where id = ${id} returning *`)[0]!
    for (const l of old) {
      const w = b.lines.find((x) => x.id === l.id)
      if (!w || w.product_id !== l.product_id) {
        if (D(l.issued_qty).gt(0)) fail(`${l.sku}: صُرف منه ولا يُحذف؛ أغلق السطر بدلاً من ذلك`, `${l.sku} was partly issued and cannot be removed; close the line instead`)
        await sql`delete from reservation_lines where id = ${l.id}`
        continue
      }
      if (D(w.qty).lt(l.issued_qty)) fail(`${l.sku}: صُرف ${D(l.issued_qty)}؛ لا تقل الكمية عنه`, `${l.sku}: ${D(l.issued_qty)} was issued; the quantity cannot go below it`)
      const room = w.closed ? D(0) : D(w.qty).minus(l.issued_qty)
      await (room.gt(0) ? sql`update allocations set qty = least(qty, ${room.toString()}) where reservation_line_id = ${l.id}` : sql`delete from allocations where reservation_line_id = ${l.id}`)
      await sql`update reservation_lines set ${sql({ qty: w.qty, note: w.note || null, closed: w.closed })} where id = ${l.id}`
    }
    const fresh = b.lines.filter((l) => !old.some((x) => x.id === l.id && x.product_id === l.product_id))
    if (fresh.length) await sql`insert into reservation_lines ${sql(fresh.map((l) => ({ reservation_id: id, product_id: l.product_id, qty: l.qty, note: l.note || null, closed: l.closed })))}`
  }
  if (b.hold) await allocate(ctx, { warehouse_id: r.warehouse_id, strategy: 'priority', type: 'reservation', reservation_id: r.id })
  await settle(sql, r.id)
  return one(sql, sql`select * from reservations where id = ${r.id}`)
}
/** A reservation is done when every line is issued or closed, and open again when goods come back. */
async function settle(sql: Tx, id: number) {
  await sql`update reservations r set status = case when exists (select 1 from reservation_lines where reservation_id = r.id and not closed and issued_qty < qty) then 'open' else 'done' end where id = ${id} and status <> 'cancelled'`
}

/** Goods leave the stock for internal use: their cost lands on a cost centre, project, production order or machine; or they move to another warehouse. */
export async function goodsIssue(ctx: Ctx, b: z.output<typeof zGoodsIssue>, reservation?: number) {
  const { sql, user } = ctx
  const { keep, name } = await targetOf(sql, b, true)
  const r = reservation ? await lockReservation(sql, reservation) : null
  if (r && r.status !== 'open') fail('الحجز مغلق', 'The reservation is closed')
  const wanted = r ? await sql`select l.*, a.id as allocation_id, coalesce(a.qty, 0) as allocated from reservation_lines l left join allocations a on a.reservation_line_id = l.id where reservation_id = ${r.id}` : []
  const lines = b.lines.map((l) => {
    if (!r) return { ...l, product_id: l.product_id ?? fail('اختر الصنف', 'Choose the item'), w: null as Row | null }
    const w = wanted.find((x) => x.id === l.reservation_line_id) ?? fail('سطر لا ينتمي للحجز', 'Line does not belong to this reservation')
    const open = w.closed ? D(0) : D(w.qty).minus(w.issued_qty)
    if (D(l.qty).gt(open)) fail(`الكمية ${D(l.qty)} تتجاوز المتبقي في الحجز ${open}`, `Quantity ${D(l.qty)} exceeds the open ${open} on the reservation`)
    return { ...l, product_id: w.product_id as number, w: w as Row | null }
  }).sort((x, y) => x.product_id - y.product_id)
  if (r && new Set(lines.map((l) => l.reservation_line_id)).size !== lines.length) fail('سطر مكرر', 'Duplicate line')
  await goods(sql, lines.map((l) => l.product_id))
  const move = b.purpose === 'transfer'
  const { purpose, to_warehouse_id, ...rest } = keep
  const [doc] = await sql`insert into inventory_docs ${sql({ ...rest, ...(move ? { to_warehouse_id, cost_center_id: null, project_id: null } : { purpose }), number: await nextNumber(sql, move ? 'STK' : 'GI', b.date), kind: move ? 'transfer' : 'issue', date: b.date, reason: b.reason || null, reservation_id: r?.id ?? null, created_by: user.id } as Row)} returning *`
  await lockStock(ctx, lines.map((l) => l.product_id), [b.warehouse_id, ...(move ? [to_warehouse_id as number] : [])])
  const gl: Line[] = [], dims = { cc: keep.cost_center_id, project: keep.project_id }
  let total = D(0)
  for (const l of lines) {
    const p = await one(sql, sql`select * from products where id = ${l.product_id}`)
    const lots: LotQty[] | undefined = p.track_lots && l.pick?.length ? await lotsByCode(sql, p.id, l.pick) : undefined
    const m = { product: p.id as number, warehouse: b.warehouse_id, date: b.date, source: ['inventory', doc!.id] as [string, number], qty: l.qty, lots, own: l.w?.allocated ?? 0 }
    const { value } = await (move ? relocate(ctx, { ...m, to: to_warehouse_id as number }) : issue(ctx, m))
    await sql`insert into inventory_doc_lines ${sql({ doc_id: doc!.id, product_id: p.id, reservation_line_id: l.w?.id ?? null, qty: l.qty, value: value.toFixed(2) })}`
    if (l.w) {
      if (l.w.allocation_id) await consumeAllocation(sql, l.w.allocation_id, l.qty)
      await sql`update reservation_lines set issued_qty = issued_qty + ${l.qty}, closed = closed or ${l.final} where id = ${l.w.id}`
      if (l.final) await sql`delete from allocations where reservation_line_id = ${l.w.id}`
    }
    if (move) continue
    total = total.plus(value)
    gl.push({ account: inventoryAccount(p.type), amount: value.neg() })
    if (purpose === 'production') await component(sql, keep.production_id, p.id, l.qty, value.toFixed(2))
    if (purpose === 'maintenance') await sql`insert into work_order_parts ${sql({ work_order_id: keep.work_order_id, product_id: p.id, warehouse_id: b.warehouse_id, qty: l.qty, value: value.toFixed(2) })}`
  }
  if (!move) {
    await charge(sql, keep, total.toFixed(2))
    await post(ctx, { date: b.date, memo: `صرف مخزني ${doc!.number} — ${name}`, source: ['inventory', doc!.id], lines: [{ account: expenseOf(keep), amount: total, ...(purpose === 'production' ? {} : dims) }, ...gl] })
  }
  if (r) await settle(sql, r.id)
  return doc!
}
const expenseOf = (k: Row): string | number => (k.purpose === 'production' ? 'wip' : k.purpose === 'maintenance' ? 'maintenance_expense' : k.account_id ?? 'consumption_expense')
/** What is issued beyond the recipe is part of the order's material and of its cost. */
async function component(sql: Tx, order: number, product: number, qty: string, value: string) {
  const [c] = await sql`update production_components set qty = qty + ${qty}, value = value + ${value} where id = (select id from production_components where production_id = ${order} and product_id = ${product} order by id limit 1) returning id`
  if (!c) await sql`insert into production_components ${sql({ production_id: order, product_id: product, qty, value })}`
}
async function charge(sql: Tx, k: Row, value: string) {
  if (k.purpose === 'production') await sql`update production_orders set material_cost = material_cost + ${value}, wip_value = wip_value + ${value} where id = ${k.production_id}`
  if (k.purpose === 'maintenance') await sql`update work_orders set parts_cost = parts_cost + ${value} where id = ${k.work_order_id}`
}
/** Issues a reservation, all of what is open or the lines given. */
export async function issueReservation(ctx: Ctx, id: number, b: z.output<typeof zFromReservation>) {
  const { sql } = ctx
  const r = await one(sql, sql`select * from reservations where id = ${id}`)
  const open = b.lines ?? (await sql`select id, qty - issued_qty as qty from reservation_lines where reservation_id = ${id} and not closed and issued_qty < qty order by id`).map((l) => ({ reservation_line_id: l.id as number, qty: String(l.qty), final: false }))
  if (!open.length) fail('لا توجد كميات متبقية', 'Nothing left to process')
  return goodsIssue(ctx, zGoodsIssue.parse({ ...r, date: b.date, reason: b.reason, lines: open }), id)
}

/** Goods that were not used come back at the cost they left with; the reservation is open again for them. */
export async function returnIssue(ctx: Ctx, id: number, b: z.output<typeof zGiveBack>) {
  const { sql, user } = ctx
  const d = await one(sql, sql`select * from inventory_docs where id = ${id}`), move = d.kind === 'transfer'
  const all = await sql`select l.*, p.sku, p.name, p.type, p.track_lots, p.track_serials from inventory_doc_lines l join products p on p.id = l.product_id where doc_id = ${id} order by l.product_id, l.id`
  if (!(d.kind === 'issue' || move) || !all.length) fail('هذا المستند لا يُرجع من هنا', 'This document cannot be returned here')
  if (b.date < d.date) fail('تاريخ الإرجاع قبل تاريخ الصرف', 'The return date is before the goods issue')
  if (d.purpose === 'production' && (await one(sql, sql`select status from production_orders where id = ${d.production_id} for no key update`)).status !== 'issued') fail('أُغلق أمر الإنتاج وحُمّلت التكلفة على المنتج', 'The production order is closed and the cost is in the product')
  if (d.purpose === 'maintenance' && (await one(sql, sql`select status from work_orders where id = ${d.work_order_id} for no key update`)).status !== 'open') fail('أمر الصيانة مغلق', 'This work order is closed')
  if (d.reservation_id) await lockReservation(sql, d.reservation_id)
  await sql`select id from inventory_docs where id = ${id} for no key update`
  const lines = await sql`select l.*, p.sku, p.type, p.track_lots, p.track_serials from inventory_doc_lines l join products p on p.id = l.product_id where doc_id = ${id} order by l.product_id, l.id`
  const todo = (b.lines ?? lines.filter((l) => D(l.qty).gt(l.returned_qty)).map((l) => ({ line_id: l.id as number, qty: D(l.qty).minus(l.returned_qty).toString(), pick: null })))
  if (!todo.length) fail('أُرجع المستند كاملاً', 'The document has been returned in full')
  if (new Set(todo.map((x) => x.line_id)).size !== todo.length) fail('سطر مكرر', 'Duplicate line')
  const { id: _i, number: _n, kind: _k, date: _d, reason: _r, reverses_id: _v, created_by: _c, warehouse_id, to_warehouse_id, ...same } = d
  const [doc] = await sql`insert into inventory_docs ${sql({ ...same, ...(move ? { warehouse_id: to_warehouse_id, to_warehouse_id: warehouse_id } : { warehouse_id }), number: await nextNumber(sql, move ? 'STK' : 'GI', b.date), kind: move ? 'transfer' : 'issue_return', date: b.date, reason: b.reason || null, reverses_id: id, created_by: user.id } as Row)} returning *`
  await lockStock(ctx, lines.map((l) => l.product_id), [warehouse_id, ...(move ? [to_warehouse_id] : [])])
  const gl: Line[] = [], source: [string, number] = ['inventory', doc!.id]
  let total = D(0)
  for (const x of todo) {
    const l = lines.find((y) => y.id === x.line_id) ?? fail('سطر لا ينتمي للمستند', 'Line does not belong to this document'), open = D(l.qty).minus(l.returned_qty)
    if (D(x.qty).gt(open)) fail(`${l.sku}: الكمية المرتجعة تتجاوز المتاح ${open}`, `${l.sku}: return quantity exceeds the returnable ${open}`)
    let lots: LotQty[] = []
    if (l.track_lots) { // exactly the batches that left and have not come back
      const out = await sql`select lm.lot_id, -sum(lm.qty) as qty from lot_moves lm join stock_moves m on m.id = lm.move_id join inventory_docs i on m.source_type = 'inventory' and i.id = m.source_id
        where (i.id = ${id} or i.reverses_id = ${id}) and m.product_id = ${l.product_id} and m.warehouse_id = ${warehouse_id} group by 1 having -sum(lm.qty) > 0 order by 1`
      const named = x.pick?.length ? await lotsByCode(sql, l.product_id, x.pick) : null
      if (named && (!sum(named.map((y) => y.qty)).eq(x.qty) || named.some((y) => D(out.find((z) => z.lot_id === y.lot_id)?.qty).lt(y.qty)))) fail(`${l.sku}: الأرقام المحددة لم تُصرف في هذا المستند أو لا تساوي الكمية`, `${l.sku}: the chosen numbers were not issued here or do not add up`)
      if (l.track_serials && !named && !sum(out.map((y) => y.qty)).eq(x.qty)) fail(`${l.sku}: حدّد الأرقام التسلسلية المرتجعة`, `${l.sku}: say which serial numbers come back`)
      lots = named ?? takeLots(out, x.qty) ?? fail(`${l.sku}: التشغيلات غير مكتملة`, `${l.sku}: batches are incomplete`)
    }
    let value = prorate(D(l.value).minus(l.returned_value), x.qty, open)
    if (move) value = (await relocate(ctx, { product: l.product_id, warehouse: to_warehouse_id, to: warehouse_id, date: b.date, source, qty: x.qty, lots: l.track_lots ? lots : undefined, expired: true })).value
    else await stockIn(ctx, { product: l.product_id, warehouse: warehouse_id, date: b.date, source, qty: x.qty, value, lots })
    await sql`update inventory_doc_lines set returned_qty = returned_qty + ${x.qty}, returned_value = returned_value + ${move ? prorate(D(l.value).minus(l.returned_value), x.qty, open).toFixed(2) : value.toFixed(2)} where id = ${l.id}`
    await sql`insert into inventory_doc_lines ${sql({ doc_id: doc!.id, product_id: l.product_id, qty: x.qty, value: value.toFixed(2), returned_qty: x.qty, returned_value: value.toFixed(2) })}`
    if (l.reservation_line_id) await sql`update reservation_lines set issued_qty = issued_qty - ${x.qty} where id = ${l.reservation_line_id}`
    if (move) continue
    total = total.plus(value)
    gl.push({ account: inventoryAccount(l.type), amount: value })
    if (d.purpose === 'production') {
      await sql`update production_components set qty = qty - ${x.qty}, value = value - ${value.toFixed(2)} where production_id = ${d.production_id} and product_id = ${l.product_id} and qty > ${x.qty}`
      await sql`delete from production_components where production_id = ${d.production_id} and product_id = ${l.product_id} and qty = ${x.qty} and value = ${value.toFixed(2)}`
    }
    if (d.purpose === 'maintenance') await giveBackPart(sql, d.work_order_id, l.product_id, warehouse_id, x.qty, value.toFixed(2))
  }
  if (!move) {
    await charge(sql, d, total.neg().toFixed(2))
    await post(ctx, { date: b.date, memo: `إرجاع صرف ${doc!.number} — ${d.number}`, source, lines: [{ account: expenseOf(d), amount: total.neg(), ...(d.purpose === 'production' ? {} : { cc: d.cost_center_id, project: d.project_id }) }, ...gl] })
  }
  if (d.reservation_id) await settle(sql, d.reservation_id)
  return doc!
}
async function giveBackPart(sql: Tx, order: number, product: number, site: number, qty: string, value: string) {
  const [p] = await sql`select * from work_order_parts where work_order_id = ${order} and product_id = ${product} and warehouse_id = ${site} and qty >= ${qty} order by (qty = ${qty}) desc, id desc limit 1`
  if (p) await (D(p.qty).eq(qty) ? sql`delete from work_order_parts where id = ${p.id}` : sql`update work_order_parts set qty = qty - ${qty}, value = value - ${value} where id = ${p.id}`)
}

const view = (sql: Tx) => sql`select r.*, w.name as warehouse, t.name as to_warehouse, c.name as cost_center, j.name as project, m.number as production, o.number as work_order, e.name as equipment, u.name as creator,
  coalesce(c.name, j.name, m.number, o.number || ' · ' || e.name, t.name) as target, x.items, x.qty, x.issued, x.held, x.open, r.status = 'open' and r.need_date < ${today()} as late,
  case when r.status <> 'open' then r.status when x.issued > 0 then 'part_issued' when x.open <= x.held then 'held' else 'open' end as state
  from reservations r join warehouses w on w.id = r.warehouse_id left join warehouses t on t.id = r.to_warehouse_id left join cost_centers c on c.id = r.cost_center_id and r.purpose <> 'maintenance' left join projects j on j.id = r.project_id
  left join production_orders m on m.id = r.production_id left join work_orders o on o.id = r.work_order_id left join equipment e on e.id = o.equipment_id left join users u on u.id = r.created_by
  cross join lateral (select count(*)::int as items, sum(l.qty) as qty, sum(l.issued_qty) as issued, coalesce(sum(a.qty), 0) as held, sum(case when l.closed then 0 else l.qty - l.issued_qty end) as open from reservation_lines l left join allocations a on a.reservation_line_id = l.id where l.reservation_id = r.id) x`
export const reservationLines = (sql: Tx, id: number) => sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom, p.track_lots, p.track_serials, coalesce(a.qty, 0) as allocated, coalesce(b.qty, 0) as on_hand, sp.bin, case when l.closed then 0 else l.qty - l.issued_qty end as open,
  coalesce(b.qty, 0) - coalesce((select sum(qty) from allocations x where x.product_id = l.product_id and x.warehouse_id = r.warehouse_id and x.reservation_line_id is distinct from l.id), 0) as free
  from reservation_lines l join reservations r on r.id = l.reservation_id join products p on p.id = l.product_id left join allocations a on a.reservation_line_id = l.id left join stock_balances b on b.product_id = l.product_id and b.warehouse_id = r.warehouse_id
  left join site_products sp on sp.product_id = l.product_id and sp.warehouse_id = r.warehouse_id where l.reservation_id = ${id} order by l.id`

export function reservationRoutes(app: FastifyInstance) {
  const tag = 'Reservations', read = ['inventory:read', ...WANTS].join('|'), write = 'inventory:write'
  route(app, { method: 'GET', url: '/reservations', perm: read, tag, summary: 'Reservations', query: zList }, ({ sql, query }) =>
    list(sql, view(sql), query, { search: ['number', 'target', 'recipient', 'warehouse', 'notes'], filters: ['status', 'state', 'purpose', 'warehouse_id', 'production_id', 'work_order_id', 'project_id', 'cost_center_id'], order: "x.status = 'open' desc, x.id desc" }))
  route(app, { method: 'GET', url: '/reservations/lines', perm: read, tag, summary: 'Open reserved material line by line, with the stock that is there for it', query: zList }, ({ sql, query }) =>
    list(sql, sql`select l.id, r.id as reservation_id, r.number, r.need_date, r.purpose, r.warehouse_id, w.name as warehouse, x.target, r.recipient, r.priority, l.product_id, p.sku, p.name as product, p.name_en as product_en, p.uom, l.qty, l.issued_qty, l.qty - l.issued_qty as open, coalesce(a.qty, 0) as allocated, coalesce(b.qty, 0) as on_hand, sp.bin,
      case when coalesce(a.qty, 0) >= l.qty - l.issued_qty then 'held' when coalesce(b.qty, 0) >= l.qty - l.issued_qty then 'open' else 'short' end as state
      from reservation_lines l join (${view(sql)}) x on x.id = l.reservation_id join reservations r on r.id = l.reservation_id join warehouses w on w.id = r.warehouse_id join products p on p.id = l.product_id left join allocations a on a.reservation_line_id = l.id
      left join stock_balances b on b.product_id = l.product_id and b.warehouse_id = r.warehouse_id left join site_products sp on sp.product_id = l.product_id and sp.warehouse_id = r.warehouse_id where r.status = 'open' and not l.closed and l.issued_qty < l.qty`,
    query, { search: ['number', 'sku', 'product', 'target', 'recipient'], filters: ['warehouse_id', 'product_id', 'purpose', 'state', 'reservation_id'], order: 'x.need_date, x.priority, x.id' }))
  route(app, { method: 'GET', url: '/reservations/:id', perm: read, tag, summary: 'Reservation with its lines and what was issued for it' }, async ({ sql, id }) => ({
    ...(await one(sql, sql`select * from (${view(sql)}) x where id = ${id}`)), lines: await reservationLines(sql, id),
    docs: await sql`select d.id, d.number, d.date, d.kind, d.reverses_id, u.name as creator, (select sum(value) from inventory_doc_lines where doc_id = d.id) as value from inventory_docs d left join users u on u.id = d.created_by where reservation_id = ${id} order by d.id`,
  }))
  route(app, { method: 'POST', url: '/reservations', perm: null, tag, summary: 'Reserve material for a cost centre, project, production order, maintenance order or another warehouse', body: zReservation }, (c) => save(c, c.body))
  route(app, { method: 'PUT', url: '/reservations/:id', perm: null, tag, summary: 'Change an open reservation', body: zReservation }, (c) => save(c, c.body, c.id))
  route(app, { method: 'POST', url: '/reservations/:id/issue', perm: write, tag, summary: 'Goods issue for a reservation', body: zFromReservation }, (c) => issueReservation(c, c.id, c.body))
  route(app, { method: 'POST', url: '/reservations/:id/cancel', perm: null, tag, summary: 'Cancel what is still open' }, async (c) => {
    mayReserve(c)
    const { sql, id } = c, r = await lockReservation(sql, id)
    if (r.status !== 'open') fail('الحجز مغلق', 'The reservation is closed')
    await sql`delete from allocations where reservation_line_id in (select id from reservation_lines where reservation_id = ${id})`
    return one(sql, sql`update reservations set status = case when exists (select 1 from reservation_lines where reservation_id = ${id} and issued_qty > 0) then 'done' else 'cancelled' end where id = ${id} returning *`)
  })
  route(app, { method: 'POST', url: '/reservations/:id/requisition', perm: write, tag, summary: 'Ask purchasing for what the stock cannot cover' }, async (c) => {
    const { sql, id } = c, r = await lockReservation(sql, id)
    if (r.status !== 'open') fail('الحجز مغلق', 'The reservation is closed')
    const short = new Map<number, ReturnType<typeof D>>()
    for (const [product, own] of Map.groupBy(await reservationLines(sql, id), (l) => l.product_id as number)) {
      const free = D(own[0]!.free).plus(sum(own.slice(1).map((l) => l.allocated))), miss = sum(own.map((l) => l.open)).minus(free.gt(0) ? free : 0)
      if (miss.gt(0)) short.set(product, miss)
    }
    if (!short.size) fail('المخزون يغطي الحجز كاملاً', 'The stock covers the whole reservation')
    return savePr(c, { date: today(), required_date: r.need_date < today() ? today() : r.need_date, warehouse_id: r.warehouse_id, reason: `نقص الحجز ${r.number}`, lines: [...short].map(([product_id, q]) => ({ product_id, qty: q.toString() })) })
  })
  route(app, { method: 'POST', url: '/reservations/close-old', perm: write, tag, summary: 'Close reservations whose date is long past', body: z.object({ before: zDate }) }, async ({ sql, body: b }) => {
    const ids = (await sql`select id from reservations where status = 'open' and need_date < ${b.before} order by id for no key update`).map((r) => r.id as number)
    await sql`delete from allocations where reservation_line_id in (select id from reservation_lines where reservation_id = any(${ids}))`
    await sql`update reservations r set status = case when exists (select 1 from reservation_lines where reservation_id = r.id and issued_qty > 0) then 'done' else 'cancelled' end where id = any(${ids})`
    return { closed: ids.length }
  })
  route(app, { method: 'POST', url: '/goods-issues', perm: write, tag, summary: 'Goods issue without a reservation', body: zGoodsIssue }, (c) => goodsIssue(c, c.body))
  route(app, { method: 'POST', url: '/inventory/docs/:id/return', perm: write, tag, summary: 'Goods come back from an internal issue', body: zGiveBack }, (c) => returnIssue(c, c.id, c.body))
}
