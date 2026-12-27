import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, fail, list, nextNumber, one, r2, route, today, zDate, zId, zList, zPrice, zSigned } from '../core.ts'
import { inventoryAccount, post, type Line } from '../ledger.ts'
import { lockStock, stockIn, stockOut } from '../stock.ts'

const zDoc = z.object({
  kind: z.enum(['adjustment', 'count', 'transfer', 'opening']), date: zDate.default(today), warehouse_id: zId, to_warehouse_id: zId.nullish(), reason: z.string().max(500).nullish(),
  // qty: signed change (adjustment), counted quantity (count), quantity moved (transfer) or opening quantity
  lines: z.array(z.object({ product_id: zId, qty: zSigned, unit_cost: zPrice.nullish() })).min(1).max(500),
})

export function inventoryRoutes(app: FastifyInstance) {
  const tag = 'Inventory'
  route(app, { method: 'GET', url: '/inventory/docs', perm: 'inventory:read', tag, summary: 'Stock documents', query: zList }, ({ sql, query }) =>
    list(sql, sql`select d.*, w.name as warehouse, t.name as to_warehouse, u.name as creator, coalesce((select sum(value) from stock_moves where source_type = 'inventory' and source_id = d.id and (d.kind <> 'transfer' or qty > 0)), 0) as value
      from inventory_docs d join warehouses w on w.id = d.warehouse_id left join warehouses t on t.id = d.to_warehouse_id left join users u on u.id = d.created_by`, query, { search: ['number', 'reason', 'warehouse'], filters: ['kind'] }))
  route(app, { method: 'GET', url: '/inventory/moves', perm: 'inventory:read', tag, summary: 'Stock ledger', query: zList }, ({ sql, query }) =>
    list(sql, sql`select m.*, p.sku, p.name as product, w.name as warehouse, coalesce(s.number, d.number, o.number) as document from stock_moves m join products p on p.id = m.product_id join warehouses w on w.id = m.warehouse_id
      left join shipments s on m.source_type = 'shipment' and s.id = m.source_id left join inventory_docs d on m.source_type = 'inventory' and d.id = m.source_id left join production_orders o on m.source_type = 'production' and o.id = m.source_id`,
    query, { search: ['sku', 'product', 'document'], filters: ['product_id', 'warehouse_id'] }))
  route(app, { method: 'GET', url: '/inventory/balances', perm: 'inventory:read', tag, summary: 'Stock by warehouse', query: zList }, ({ sql, query }) =>
    list(sql, sql`select b.product_id as id, b.*, p.sku, p.name as product, p.uom, w.name as warehouse, round(b.value / b.qty, 4) as unit_cost from stock_balances b join products p on p.id = b.product_id join warehouses w on w.id = b.warehouse_id where b.qty > 0`,
      query, { search: ['sku', 'product', 'warehouse'], filters: ['warehouse_id', 'product_id'], order: 'x.sku, x.warehouse' }))
  route(app, { method: 'POST', url: '/inventory/docs', perm: 'inventory:write', tag, summary: 'Adjust, count, transfer or open stock', body: zDoc }, async (c) => {
    const { sql, user, body: b } = c
    if (b.kind === 'transfer' && (!b.to_warehouse_id || b.to_warehouse_id === b.warehouse_id)) fail('اختر مستودعاً مختلفاً للتحويل إليه', 'Choose a different destination warehouse')
    if (new Set(b.lines.map((l) => l.product_id)).size !== b.lines.length) fail('منتج مكرر', 'Duplicate product')
    const to = b.kind === 'transfer' ? b.to_warehouse_id! : null
    await lockStock(c, b.lines.map((l) => l.product_id), to ? [b.warehouse_id, to] : [b.warehouse_id])
    const [doc] = await sql`insert into inventory_docs ${sql({ number: await nextNumber(sql, 'STK', b.date), kind: b.kind, date: b.date, warehouse_id: b.warehouse_id, to_warehouse_id: to, reason: b.reason ?? null, created_by: user.id })} returning *`
    const gl: Line[] = []
    const offset = b.kind === 'opening' ? 'opening_equity' : 'inventory_adjustment'
    for (const l of b.lines) {
      const p = await one(sql, sql`select * from products where id = ${l.product_id}`)
      if (p.type === 'service') fail('الخدمات لا تُخزّن', 'Services are not stocked')
      const m = { product: l.product_id, warehouse: b.warehouse_id, date: b.date, source: ['inventory', doc!.id] as [string, number] }
      const bal = await one(sql, sql`select * from stock_balances where product_id = ${l.product_id} and warehouse_id = ${b.warehouse_id}`)
      const qty = b.kind === 'count' ? D(l.qty).minus(bal.qty) : D(l.qty)
      if (b.kind === 'count' ? D(l.qty).lt(0) : b.kind === 'adjustment' ? qty.isZero() : qty.lte(0)) fail('كمية غير صالحة', 'Invalid quantity')
      if (qty.isZero()) continue
      if (to) {
        const value = await stockOut(c, { ...m, qty })
        await stockIn(c, { ...m, warehouse: to, qty, value }) // same account, so no GL effect
      } else if (qty.gt(0)) {
        const unit = l.unit_cost ?? (D(bal.qty).gt(0) ? D(bal.value).div(bal.qty) : p.purchase_price)
        const value = r2(qty.times(unit))
        await stockIn(c, { ...m, qty, value })
        gl.push({ account: inventoryAccount(p.type), amount: value }, { account: offset, amount: value.neg() })
      } else {
        const value = await stockOut(c, { ...m, qty: qty.neg() })
        gl.push({ account: inventoryAccount(p.type), amount: value.neg() }, { account: offset, amount: value })
      }
    }
    if (gl.length) await post(c, { date: b.date, memo: `مستند مخزني ${doc!.number}${b.reason ? ` — ${b.reason}` : ''}`, source: ['inventory', doc!.id], lines: gl })
    return doc
  })
}
