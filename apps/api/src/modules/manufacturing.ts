import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, fail, list, need, nextNumber, one, r2, route, today, zDate, zId, zList, zMoney, zPct, zQty, type Ctx } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { inventoryAccount, post, type Line } from '../ledger.ts'
import { blockedSite, closeReservations, lockStock, lotFor, lotsByCode, stockIn, stockOut, type LotQty } from '../stock.ts'
import { holdForInspection, planFor } from './quality.ts'
import { saveOrder, zCode } from './trade.ts'

const zBom = z.object({
  product_id: zId, output_qty: zQty.default('1'), kind: z.enum(['make', 'kit']).default('make'),
  lines: z.array(z.object({ product_id: zId, qty: zQty, scrap_pct: zPct.default('0') })).min(1),
  operations: z.array(z.object({ work_center_id: zId, name: z.string().min(1).max(200), minutes: zMoney })).default([]),
})
const zProduction = z.object({ product_id: zId, warehouse_id: zId, qty: zQty, date: zDate.default(today), due_date: zDate.nullish() })

export async function createProduction({ sql, user }: Ctx, b: z.output<typeof zProduction>) {
  const [bom] = await sql`select * from boms where product_id = ${b.product_id} and active and kind = 'make'`
  if (!bom) fail('لا توجد قائمة مواد نشطة لهذا المنتج', 'No active bill of materials for this product')
  const [m] = await sql`insert into production_orders ${sql({ number: await nextNumber(sql, 'MO', b.date), product_id: b.product_id, bom_id: bom!.id, warehouse_id: b.warehouse_id, qty: b.qty, date: b.date, due_date: b.due_date ?? null, created_by: user.id })} returning *`
  await freeze(sql, m!, bom!)
  return m!
}
/** Freezes the recipe on the order: later BOM changes must not rewrite history. */
const freeze = (sql: Tx, m: Row, bom: Row) => sql`insert into production_components (production_id, product_id, qty) select ${m.id}, product_id, round(sum(qty / (1 - scrap_pct / 100)) * ${m.qty}::numeric / ${bom.output_qty}::numeric, 4) from bom_lines where bom_id = ${bom.id} group by product_id`

const zIssue = z.object({ date: zDate.default(today), picks: z.array(zCode.extend({ product_id: zId })).max(1000).optional() })
export async function issueMaterials(c: Ctx, id: number, body: z.output<typeof zIssue>) {
  const { sql } = c
  const m = await one(sql, sql`select * from production_orders where id = ${id} for no key update`)
  if (m.status !== 'draft') fail('سبق صرف المواد', 'Materials were already issued')
  const comps = await sql`select c.*, p.type from production_components c join products p on p.id = c.product_id where production_id = ${id} order by c.product_id`
  await lockStock(c, comps.map((x) => x.product_id), [m.warehouse_id])
  const gl: Line[] = []
  let total = D(0)
  for (const x of comps) {
    const picks = body.picks?.filter((k) => k.product_id === x.product_id)
    const value = await stockOut(c, { lots: picks?.length ? await lotsByCode(sql, x.product_id, picks) : undefined, product: x.product_id, warehouse: m.warehouse_id, qty: x.qty, date: body.date, source: ['production', id] })
    await sql`update production_components set value = ${value.toFixed(2)} where id = ${x.id}`
    gl.push({ account: inventoryAccount(x.type), amount: value.neg() })
    total = total.plus(value)
  }
  await post(c, { date: body.date, memo: `صرف مواد ${m.number}`, source: ['production', id], lines: [{ account: 'wip', amount: total }, ...gl] })
  return (await sql`update production_orders set status = 'issued', material_cost = ${total.toFixed(2)}, wip_value = ${total.toFixed(2)} where id = ${id} returning *`)[0]
}
const zComplete = z.object({ date: zDate.default(today), qty: zQty.nullish(), serials: z.array(z.string().trim().min(1).max(60)).max(5000).optional() })
export async function completeProduction(c: Ctx, id: number, body: z.output<typeof zComplete>) {
  const { sql } = c
  const m = await one(sql, sql`select m.*, p.sku, p.type, p.track_lots, p.track_serials, p.shelf_life_days from production_orders m join products p on p.id = m.product_id where m.id = ${id} for no key update of m`)
  if (m.status !== 'issued') fail('اصرف المواد أولاً', 'Issue materials first')
  const qty = body.qty ?? m.qty
  if (D(qty).gt(m.qty)) fail('الكمية المنتجة أكبر من المخططة', 'Produced quantity exceeds the planned quantity')
  const [op] = await sql`select coalesce(sum(o.minutes / 60 * w.hourly_rate), 0) * ${m.qty}::numeric / b.output_qty as cost from boms b left join bom_operations o on o.bom_id = b.id left join work_centers w on w.id = o.work_center_id where b.id = ${m.bom_id} group by b.output_qty`
  const operation = r2(op!.cost), total = D(m.wip_value).plus(operation)
  const plan = await planFor(sql, m.product_id, 'production', null)
  await lockStock(c, [m.product_id], plan ? [m.warehouse_id, await blockedSite(sql, m.warehouse_id)] : [m.warehouse_id])
  // the production order number is the batch number, so finished goods trace back to their materials
  const expiry = m.shelf_life_days ? addDays(body.date, m.shelf_life_days) : null, lots: LotQty[] = []
  if (m.track_serials) {
    const codes = body.serials ?? []
    if (!D(qty).isInteger() || codes.length !== Number(qty) || new Set(codes).size !== codes.length) fail(`${m.sku}: أدخل رقماً تسلسلياً مختلفاً لكل قطعة منتجة`, `${m.sku}: enter a different serial number for every unit produced`)
    for (const x of codes) lots.push({ lot_id: (await lotFor(sql, m.product_id, x, expiry)).id, qty: '1' })
  } else if (m.track_lots) lots.push({ lot_id: (await lotFor(sql, m.product_id, m.number, expiry)).id, qty })
  await stockIn(c, { lots, product: m.product_id, warehouse: m.warehouse_id, qty, value: total, date: body.date, source: ['production', id] })
  if (plan) await holdForInspection(c, plan, { product: m.product_id, warehouse: m.warehouse_id, date: body.date, source: ['production', id], qty, lots })
  await post(c, { date: body.date, memo: `إتمام إنتاج ${m.number}`, source: ['production', id], lines: [{ account: inventoryAccount(m.type), amount: total }, { account: 'wip', amount: D(m.wip_value).neg() }, { account: 'manufacturing_absorbed', amount: operation.neg() }] })
  await closeReservations(sql, 'production_id', id)
  return (await sql`update production_orders set status = 'done', produced_qty = ${qty}, operation_cost = ${operation.toFixed(2)}, wip_value = 0 where id = ${id} returning *`)[0]
}

/** Net requirements across the whole company, exploding finished goods into their components. */
async function mrp(sql: Tx): Promise<Row[]> {
  const products = await sql`select p.id, p.sku, p.name, p.uom, p.reorder_point, p.reorder_qty, p.supplier_id, v.name as supplier, s.on_hand, s.reserved, s.incoming, b.id as bom_id, b.output_qty
    from products p join stock_position s on s.product_id = p.id left join boms b on b.product_id = p.id and b.active and b.kind = 'make' left join partners v on v.id = p.supplier_id where p.active`
  const lines = await sql`select * from bom_lines where bom_id in (select id from boms where active)`
  const byId = new Map(products.map((p) => [p.id, p]))
  const depth = new Map<number, number>()
  const level = (id: number): number => { // longest path below a product; parents must be planned before children
    if (depth.has(id)) return depth.get(id)!
    depth.set(id, 0)
    const p = byId.get(id)
    const d = p?.bom_id ? 1 + Math.max(0, ...lines.filter((l) => l.bom_id === p.bom_id).map((l) => level(l.product_id))) : 0
    depth.set(id, d)
    return d
  }
  const extra = new Map<number, ReturnType<typeof D>>()
  const out: Row[] = []
  for (const p of [...products].sort((a, b) => level(b.id) - level(a.id) || a.id - b.id)) {
    const dependent = extra.get(p.id) ?? D(0)
    const projected = D(p.on_hand).plus(p.incoming).minus(p.reserved).minus(dependent)
    if (projected.gte(p.reorder_point)) continue
    const short = D(p.reorder_point).minus(projected)
    const qty = short.lt(p.reorder_qty) ? D(p.reorder_qty) : short
    if (p.bom_id) for (const l of lines.filter((x) => x.bom_id === p.bom_id))
      extra.set(l.product_id, (extra.get(l.product_id) ?? D(0)).plus(qty.div(p.output_qty).times(l.qty).div(D(1).minus(D(l.scrap_pct).div(100)))))
    out.push({ product_id: p.id, sku: p.sku, product: p.name, uom: p.uom, on_hand: p.on_hand, reserved: p.reserved, incoming: p.incoming, dependent: dependent.toDecimalPlaces(4).toString(), reorder_point: p.reorder_point, qty: qty.toDecimalPlaces(4, 0).toString(), action: p.bom_id ? 'make' : 'buy', supplier_id: p.supplier_id, supplier: p.supplier })
  }
  return out
}

export function manufacturingRoutes(app: FastifyInstance) {
  const tag = 'Manufacturing', read = 'manufacturing:read', write = 'manufacturing:write'
  route(app, { method: 'GET', url: '/boms', perm: read, tag, summary: 'Bills of materials', query: zList }, ({ sql, query }) =>
    list(sql, sql`select b.*, p.sku, p.name as product, p.name_en as product_en, p.uom, (select json_agg(json_build_object('product_id', l.product_id, 'product', c.name, 'uom', c.uom, 'qty', l.qty::text, 'scrap_pct', l.scrap_pct::text) order by l.id) from bom_lines l join products c on c.id = l.product_id where bom_id = b.id) as lines,
      (select coalesce(json_agg(json_build_object('work_center_id', o.work_center_id, 'work_center', w.name, 'name', o.name, 'minutes', o.minutes::text) order by o.id), '[]') from bom_operations o join work_centers w on w.id = o.work_center_id where bom_id = b.id) as operations
      from boms b join products p on p.id = b.product_id where b.active`, query, { search: ['sku', 'product'], filters: ['kind'] }))
  route(app, { method: 'POST', url: '/boms', perm: write, tag, summary: 'Create BOM (replaces the active version)', body: zBom }, (c) => saveBom(c.sql, c.body))
  route(app, { method: 'PUT', url: '/boms/:id', perm: write, tag, summary: 'Change BOM: saved as a new version, existing production orders keep theirs', body: zBom }, async ({ sql, id, body }) => {
    const old = await one(sql, sql`select * from boms where id = ${id} for no key update`)
    if (!old.active) fail('توجد نسخة أحدث من هذه القائمة', 'There is a newer version of this BOM')
    if (old.product_id !== body.product_id) fail('لا يتغير منتج القائمة؛ أنشئ قائمة جديدة', 'The product of a BOM is fixed; create a new BOM')
    return saveBom(sql, body)
  })
  async function saveBom(sql: Tx, b: z.output<typeof zBom>) {
    const p = await one(sql, sql`select * from products where id = ${b.product_id}`)
    if (b.kind === 'make' ? p.type !== 'finished' : p.type === 'service') fail('قائمة التصنيع للمنتجات المصنّعة فقط، وقائمة الأطقم لأي صنف مخزني', 'Manufacturing BOMs are for finished products only; kit BOMs for any stocked item')
    const svc = await sql`select 1 from products where id = any(${b.lines.map((l) => l.product_id)}) and type = 'service'`
    if (svc.length) fail('لا يمكن أن تكون الخدمة مكوّناً مخزنياً', 'A service cannot be a stock component')
    await sql`update boms set active = false where product_id = ${b.product_id} and active`
    const [bom] = await sql`insert into boms ${sql({ product_id: b.product_id, output_qty: b.output_qty, kind: b.kind })} returning *`
    await sql`insert into bom_lines ${sql(b.lines.map((l) => ({ ...l, bom_id: bom!.id })))}`
    if (b.operations.length) await sql`insert into bom_operations ${sql(b.operations.map((o) => ({ ...o, bom_id: bom!.id })))}`
    const [loop] = await sql`with recursive t(id) as (select product_id from bom_lines where bom_id = ${bom!.id} union select l.product_id from t join boms b on b.product_id = t.id and b.active join bom_lines l on l.bom_id = b.id) select 1 from t where id = ${b.product_id}`
    if (loop) fail('قائمة المواد تحتوي حلقة: المنتج مكوّن من نفسه', 'BOM is circular: the product would contain itself')
    return bom
  }

  const orders = (sql: Tx) => sql`select m.*, p.sku, p.name as product, p.name_en as product_en, p.uom, p.track_serials, w.name as warehouse from production_orders m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id`
  route(app, { method: 'GET', url: '/production', perm: read, tag, summary: 'Production orders', query: zList }, ({ sql, query }) => list(sql, orders(sql), query, { search: ['number', 'sku', 'product'], filters: ['status'] }))
  route(app, { method: 'GET', url: '/production/:id', perm: read, tag, summary: 'Production order' }, async ({ sql, id }) => {
    const m = await one(sql, sql`select * from (${orders(sql)}) x where id = ${id}`)
    return { ...m, components: await sql`select c.*, p.sku, p.name as product, p.name_en as product_en, p.uom, p.track_lots, p.track_serials, coalesce(b.qty, 0) as on_hand from production_components c join products p on p.id = c.product_id left join stock_balances b on b.product_id = c.product_id and b.warehouse_id = ${m.warehouse_id} where production_id = ${id} order by c.id` }
  })
  route(app, { method: 'POST', url: '/production', perm: write, tag, summary: 'Create production order', body: zProduction }, (c) => createProduction(c, c.body))
  route(app, { method: 'PUT', url: '/production/:id', perm: write, tag, summary: 'Change order: everything before materials are issued, only the due date after', body: zProduction }, async ({ sql, id, body: b }) => {
    const m = await one(sql, sql`select * from production_orders where id = ${id} for no key update`)
    if (!['draft', 'issued'].includes(m.status)) fail('أمر الإنتاج مغلق ولا يمكن تعديله', 'The production order is closed and cannot be changed')
    if (b.product_id !== m.product_id) fail('لا يتغير منتج الأمر؛ ألغِه وأنشئ غيره', 'The product is fixed; cancel the order and create another')
    if (m.status === 'issued' && (!D(b.qty).eq(m.qty) || b.warehouse_id !== m.warehouse_id || b.date !== m.date)) fail('صُرفت المواد؛ لا يتغير إلا تاريخ الاستحقاق', 'Materials are issued; only the due date can change')
    const row = (await sql`update production_orders set ${sql({ warehouse_id: b.warehouse_id, qty: b.qty, date: b.date, due_date: b.due_date ?? null })} where id = ${id} returning *`)[0]!
    if (!D(b.qty).eq(m.qty)) {
      await sql`delete from production_components where production_id = ${id}`
      await freeze(sql, row, await one(sql, sql`select * from boms where id = ${m.bom_id}`))
    }
    return row
  })
  route(app, { method: 'POST', url: '/production/:id/cancel', perm: write, tag, summary: 'Cancel draft' }, async ({ sql, id }) => {
    const [m] = await sql`update production_orders set status = 'cancelled' where id = ${id} and status = 'draft' returning *`
    if (m) await closeReservations(sql, 'production_id', id)
    return m ?? fail('لا يُلغى إلا أمر لم تُصرف مواده', 'Only orders without issued materials can be cancelled')
  })
  route(app, { method: 'POST', url: '/production/:id/issue', perm: write, tag, summary: 'Issue materials to work in progress', body: zIssue }, (c) => issueMaterials(c, c.id, c.body))
  route(app, { method: 'POST', url: '/production/:id/complete', perm: write, tag, summary: 'Receive finished goods at full cost', body: zComplete }, (c) => completeProduction(c, c.id, c.body))

  route(app, { method: 'GET', url: '/mrp', perm: read, tag, summary: 'Material requirements planning' }, ({ sql }) => mrp(sql))
  route(app, { method: 'POST', url: '/mrp/run', perm: write, tag, summary: 'Turn the plan into draft production and purchase orders', body: z.object({ warehouse_id: zId }) }, async (c) => {
    need(c.user, 'purchase:write')
    await c.sql`select pg_advisory_xact_lock(4712)` // two planners pressing the button must not order twice
    const plan = await mrp(c.sql)
    const created: string[] = []
    for (const p of plan.filter((x) => x.action === 'make')) created.push((await createProduction(c, { product_id: p.product_id, warehouse_id: c.body.warehouse_id, qty: p.qty, date: today(), due_date: addDays(today(), 7) })).number)
    const buys = plan.filter((x) => x.action === 'buy' && x.supplier_id)
    for (const supplier of new Set(buys.map((x) => x.supplier_id as number)))
      created.push((await saveOrder(c, 'purchase', { partner_id: supplier, warehouse_id: c.body.warehouse_id, notes: 'MRP', lines: buys.filter((x) => x.supplier_id === supplier).map((x) => ({ product_id: x.product_id, qty: x.qty })) })).number)
    return { created, skipped: plan.filter((x) => x.action === 'buy' && !x.supplier_id).map((x) => x.sku) }
  })
}
