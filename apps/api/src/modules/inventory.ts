import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, list, need, nextNumber, one, prorate, r2, route, today, zDate, zId, zList, zPrice, zSigned, type Ctx } from '../core.ts'
import type { Row } from '../db.ts'
import { inventoryAccount, post, type Line } from '../ledger.ts'
import { blockedSite, issue, lockStock, lotFor, relocate, stockIn, type LotQty } from '../stock.ts'

const KINDS = ['adjustment', 'count', 'transfer', 'opening', 'damage', 'restore', 'scrap'] as const
export const zDoc = z.object({
  kind: z.enum(KINDS), date: zDate.default(today), warehouse_id: zId, to_warehouse_id: zId.nullish(), reason: z.string().max(500).nullish(),
  // qty: signed change (adjustment), counted quantity (count), otherwise the quantity moved
  lines: z.array(z.object({ product_id: zId, qty: zSigned, unit_cost: zPrice.nullish(), lot: z.string().trim().min(1).max(60).nullish(), expiry_date: zDate.nullish() })).min(1).max(500),
})
type Doc = Omit<z.output<typeof zDoc>, 'kind'> & { kind: (typeof KINDS)[number] | 'expired' }

export async function stockDoc(c: Ctx, b: Doc) {
  const { sql, user } = c
  if (b.kind === 'transfer' && (!b.to_warehouse_id || b.to_warehouse_id === b.warehouse_id)) fail('اختر مستودعاً مختلفاً للتحويل إليه', 'Choose a different destination warehouse')
  if (new Set(b.lines.map((l) => `${l.product_id}|${l.lot ?? ''}`)).size !== b.lines.length) fail('منتج مكرر', 'Duplicate product')
  // making set-aside goods sellable again, or writing them off, needs a second level of authority
  if (b.kind === 'restore' || b.kind === 'scrap') need(user, 'inventory:approve')
  await one(sql, sql`select 1 from warehouses where id = ${b.warehouse_id}`)
  const to = b.kind === 'transfer' ? b.to_warehouse_id! : null
  const [doc] = await sql`insert into inventory_docs ${sql({ number: await nextNumber(sql, 'STK', b.date), kind: b.kind, date: b.date, warehouse_id: b.warehouse_id, to_warehouse_id: to, reason: b.reason ?? null, created_by: user.id })} returning *`
  const blocked = ['damage', 'expired', 'restore', 'scrap'].includes(b.kind) ? await blockedSite(sql, b.warehouse_id) : null
  await lockStock(c, b.lines.map((l) => l.product_id), [b.warehouse_id, ...(to ? [to] : []), ...(blocked ? [blocked] : [])])
  const gl: Line[] = []
  const offset = b.kind === 'opening' ? 'opening_equity' : 'inventory_adjustment'
  for (const l of b.lines) {
    const p = await one(sql, sql`select * from products where id = ${l.product_id}`)
    if (p.type === 'service') fail('الخدمات لا تُخزّن', 'Services are not stocked')
    const from = b.kind === 'restore' || b.kind === 'scrap' ? blocked! : b.warehouse_id
    const m = { product: l.product_id, warehouse: from, date: b.date, source: ['inventory', doc!.id] as [string, number] }
    const bal = await one(sql, sql`select * from stock_balances where product_id = ${l.product_id} and warehouse_id = ${from}`)
    let held = D(bal.qty), lot: Row | undefined
    if (p.track_lots && l.lot) {
      ;[lot] = await sql`select l.*, coalesce(b.qty, 0) as qty from lots l left join lot_balances b on b.lot_id = l.id and b.warehouse_id = ${from} where product_id = ${p.id} and code = ${l.lot}`
      held = D(lot?.qty)
    }
    if (p.track_lots && b.kind === 'count' && !l.lot) fail(`${p.sku}: الجرد يكون لكل تشغيلة؛ اكتب رقمها`, `${p.sku}: count batch-tracked products per batch`)
    const qty = b.kind === 'count' ? D(l.qty).minus(held) : D(l.qty)
    if (b.kind === 'count' ? D(l.qty).lt(0) : b.kind === 'adjustment' ? qty.isZero() : qty.lte(0)) fail('كمية غير صالحة', 'Invalid quantity')
    if (qty.isZero()) continue
    const incoming = ['count', 'adjustment', 'opening'].includes(b.kind) && qty.gt(0)
    if (incoming) {
      if (p.track_lots && !l.lot) fail(`${p.sku}: رقم التشغيلة مطلوب`, `${p.sku}: a batch number is required`)
      const lots = p.track_lots ? [{ lot_id: (await lotFor(sql, p.id, l.lot!, l.expiry_date)).id as number, qty: qty.toString() }] : []
      const unit = l.unit_cost ?? (D(bal.qty).gt(0) ? D(bal.value).div(bal.qty) : p.purchase_price)
      const value = r2(qty.times(unit))
      await stockIn(c, { ...m, qty, value, lots })
      gl.push({ account: inventoryAccount(p.type), amount: value }, { account: offset, amount: value.neg() })
      continue
    }
    if (p.track_lots && l.lot && !lot) fail(`${p.sku}: لا توجد تشغيلة ${l.lot}`, `${p.sku}: no batch ${l.lot}`)
    const lots: LotQty[] | undefined = lot && [{ lot_id: lot.id, qty: qty.abs().toString() }]
    if (to || b.kind === 'damage' || b.kind === 'expired' || b.kind === 'restore') {
      await relocate(c, { ...m, qty, to: to ?? (b.kind === 'restore' ? b.warehouse_id : blocked!), lots, expired: b.kind !== 'restore' })
      continue
    }
    const out = await issue(c, { ...m, qty: qty.abs(), lots, expired: true })
    gl.push({ account: inventoryAccount(p.type), amount: out.value.neg() })
    if (b.kind === 'scrap') {
      const old = await sql`select id from lots where id = any(${out.lots.map((x) => x.lot_id)}) and expiry_date < ${b.date}`
      const expiredQty = out.lots.filter((x) => old.some((o) => o.id === x.lot_id)).reduce((s, x) => s.plus(x.qty), D(0))
      const expired = prorate(out.value, expiredQty, qty)
      gl.push({ account: 'expired_loss', amount: expired }, { account: 'damage_loss', amount: out.value.minus(expired) })
    } else gl.push({ account: offset, amount: out.value })
  }
  if (gl.length) await post(c, { date: b.date, memo: `مستند مخزني ${doc!.number}${b.reason ? ` — ${b.reason}` : ''}`, source: ['inventory', doc!.id], lines: gl })
  return doc!
}

export function inventoryRoutes(app: FastifyInstance) {
  const tag = 'Inventory'
  route(app, { method: 'GET', url: '/inventory/docs', perm: 'inventory:read', tag, summary: 'Stock documents', query: zList }, ({ sql, query }) =>
    list(sql, sql`select d.*, w.name as warehouse, t.name as to_warehouse, u.name as creator, coalesce((select sum(value) from stock_moves where source_type = 'inventory' and source_id = d.id and (d.kind not in ('transfer','damage','expired','restore') or qty > 0)), 0) as value
      from inventory_docs d join warehouses w on w.id = d.warehouse_id left join warehouses t on t.id = d.to_warehouse_id left join users u on u.id = d.created_by`, query, { search: ['number', 'reason', 'warehouse'], filters: ['kind', 'warehouse_id'] }))
  route(app, { method: 'GET', url: '/inventory/moves', perm: 'inventory:read', tag, summary: 'Stock ledger', query: zList }, ({ sql, query }) =>
    list(sql, sql`select m.*, p.sku, p.name as product, p.name_en as product_en, w.name as warehouse, coalesce(s.number, d.number, o.number, t.number, k.number, q.number, c.number, wo.number, sh.number) as document,
      (select string_agg(l.code, ', ') from lot_moves lm join lots l on l.id = lm.lot_id where lm.move_id = m.id) as lots from stock_moves m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id
      left join shipments s on m.source_type = 'shipment' and s.id = m.source_id left join inventory_docs d on m.source_type = 'inventory' and d.id = m.source_id left join production_orders o on m.source_type = 'production' and o.id = m.source_id
      left join transfers t on m.source_type = 'transfer' and t.id = m.source_id left join kd_orders k on m.source_type = 'kd' and k.id = m.source_id left join inspections q on m.source_type = 'inspection' and q.id = m.source_id left join landed_costs c on m.source_type = 'landed' and c.id = m.source_id left join work_orders wo on m.source_type = 'maintenance' and wo.id = m.source_id left join ship_docs sh on m.source_type = 'shipping' and sh.id = m.source_id`,
    query, { search: ['sku', 'product', 'document', 'lots'], filters: ['product_id', 'warehouse_id'] }))
  route(app, { method: 'GET', url: '/inventory/available', perm: null, tag, summary: 'What some items have at one site and in the whole company', query: z.object({ ids: z.string().max(4000), warehouse_id: zId.optional() }) }, ({ sql, query: q }) => {
    const ids = q.ids.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31).slice(0, 500), site = q.warehouse_id ?? null
    return sql`select p.id, p.sku, p.name, p.uom, coalesce(b.qty, 0) as on_hand, coalesce(a.qty, 0) as allocated, coalesce(b.qty, 0) - coalesce(a.qty, 0) as free, sp.bin, v.on_hand as company_on_hand, v.reserved, v.incoming, v.blocked,
      (select jsonb_agg(jsonb_build_object('warehouse', w.name, 'qty', x.qty) order by x.qty desc) from stock_balances x join warehouses w on w.id = x.warehouse_id where x.product_id = p.id and x.qty > 0 and w.kind not in ('transit', 'blocked', 'van')) as sites
      from products p left join stock_position v on v.product_id = p.id left join stock_balances b on b.product_id = p.id and b.warehouse_id = ${site}::int left join site_products sp on sp.product_id = p.id and sp.warehouse_id = ${site}::int
      left join lateral (select sum(qty) as qty from allocations where product_id = p.id and warehouse_id = ${site}::int) a on true where p.id = any(${ids}::int[]) and p.type <> 'service'`
  })
  route(app, { method: 'GET', url: '/inventory/balances', perm: 'inventory:read', tag, summary: 'Stock by site', query: zList }, ({ sql, query }) =>
    list(sql, sql`select b.product_id as id, b.*, p.sku, p.name as product, p.name_en as product_en, p.uom, w.name as warehouse, w.kind, round(b.value / b.qty, 4) as unit_cost, sp.bin,
      coalesce((select sum(qty) from allocations a where a.product_id = b.product_id and a.warehouse_id = b.warehouse_id), 0) as allocated
      from stock_balances b join products p on p.id = b.product_id join warehouses w on w.id = b.warehouse_id left join site_products sp on sp.product_id = b.product_id and sp.warehouse_id = b.warehouse_id where b.qty > 0`,
      query, { search: ['sku', 'product', 'warehouse', 'bin'], filters: ['warehouse_id', 'product_id', 'kind'], order: 'x.sku, x.warehouse' }))
  route(app, { method: 'POST', url: '/inventory/docs', perm: 'inventory:write', tag, summary: 'Adjust, count, transfer, open, set aside, restore or scrap stock', body: zDoc }, (c) => stockDoc(c, c.body))

  route(app, { method: 'PUT', url: '/inventory/docs/:id', perm: 'inventory:write', tag, summary: 'Change the reason of a stock document', body: z.object({ reason: z.string().trim().max(500).nullish() }) }, ({ sql, id, body: b }) => one(sql, sql`update inventory_docs set reason = ${b.reason || null} where id = ${id} returning *`))
  route(app, { method: 'PUT', url: '/inventory/lots/:id', perm: 'inventory:approve', tag, summary: 'Correct the expiry date of a batch', body: z.object({ expiry_date: zDate.nullish() }) }, ({ sql, id, body: b }) => one(sql, sql`update lots set expiry_date = ${b.expiry_date ?? null} where id = ${id} returning *`))

  route(app, { method: 'GET', url: '/inventory/lots', perm: 'inventory:read', tag, summary: 'Batches in stock with expiry status', query: zList }, ({ sql, query }) =>
    list(sql, sql`select l.id, l.code, l.expiry_date, l.product_id, p.sku, p.name as product, p.name_en as product_en, p.uom, b.warehouse_id, w.name as warehouse, w.kind, b.qty, l.expiry_date - ${today()}::date as days_left,
      round(b.qty * s.value / nullif(s.qty, 0), 2) as value, case when l.expiry_date < ${today()} then 'expired' when l.expiry_date <= ${today()}::date + 30 then 'near' else 'fresh' end as status
      from lot_balances b join lots l on l.id = b.lot_id join products p on p.id = l.product_id join warehouses w on w.id = b.warehouse_id join stock_balances s on s.product_id = l.product_id and s.warehouse_id = b.warehouse_id where b.qty > 0`,
    query, { search: ['code', 'sku', 'product', 'warehouse'], filters: ['status', 'warehouse_id', 'product_id', 'kind'], order: 'x.expiry_date nulls last, x.id' }))
  route(app, { method: 'POST', url: '/inventory/expire', perm: 'inventory:write', tag, summary: 'Set aside every expired batch of a site', body: z.object({ warehouse_id: zId, date: zDate.default(today) }) }, async (c) => {
    const { sql, body: b } = c
    const rows = await sql`select l.product_id, l.code as lot, b.qty from lot_balances b join lots l on l.id = b.lot_id where b.warehouse_id = ${b.warehouse_id} and b.qty > 0 and l.expiry_date < ${b.date} order by l.product_id, l.id limit 500`
    if (!rows.length) fail('لا توجد تشغيلات منتهية الصلاحية في هذا الموقع', 'No expired batches at this site')
    return stockDoc(c, { kind: 'expired', date: b.date, warehouse_id: b.warehouse_id, reason: 'انتهاء الصلاحية', lines: rows.map((r) => ({ product_id: r.product_id, lot: r.lot, qty: String(r.qty) })) })
  })
  route(app, { method: 'GET', url: '/inventory/lots/:id/trace', perm: 'inventory:read', tag, summary: 'Where a batch came from and who received it (recall)' }, async ({ sql, id }) => {
    const lot = await one(sql, sql`select l.*, p.sku, p.name as product, p.name_en as product_en, p.uom from lots l join products p on p.id = l.product_id where l.id = ${id}`)
    const [stock, moves] = await Promise.all([
      sql`select w.name as warehouse, w.kind, b.qty from lot_balances b join warehouses w on w.id = b.warehouse_id where b.lot_id = ${id} and b.qty > 0 order by w.id`,
      sql`select m.id, m.date, lm.qty, w.name as warehouse, coalesce(s.number, d.number, o.number, t.number, k.number, q.number, sh.number) as document, m.source_type, s.kind, pa.name as partner, pa.phone from lot_moves lm join stock_moves m on m.id = lm.move_id join warehouses w on w.id = m.warehouse_id
        left join shipments s on m.source_type = 'shipment' and s.id = m.source_id left join orders so on so.id = s.order_id left join partners pa on pa.id = so.partner_id
        left join inventory_docs d on m.source_type = 'inventory' and d.id = m.source_id left join production_orders o on m.source_type = 'production' and o.id = m.source_id
        left join transfers t on m.source_type = 'transfer' and t.id = m.source_id left join kd_orders k on m.source_type = 'kd' and k.id = m.source_id left join inspections q on m.source_type = 'inspection' and q.id = m.source_id left join ship_docs sh on m.source_type = 'shipping' and sh.id = m.source_id where lm.lot_id = ${id} order by m.id`,
    ])
    const customers = await sql`select pa.id, pa.name, pa.phone, -sum(lm.qty) as qty from lot_moves lm join stock_moves m on m.id = lm.move_id join shipments s on m.source_type = 'shipment' and s.id = m.source_id join orders o on o.id = s.order_id join partners pa on pa.id = o.partner_id
      where lm.lot_id = ${id} and o.side = 'sale' group by pa.id having sum(lm.qty) < 0 order by pa.name`
    return { ...lot, stock, moves, customers }
  })
}
