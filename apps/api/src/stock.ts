import { D, fail, prorate, r2, type Ctx, type Num } from './core.ts'
import type { Decimal } from 'decimal.js'

type Move = { product: number; warehouse: number; date: string; source: [string, number] }

/** Lock balance rows in a fixed order so that concurrent documents queue up instead of deadlocking. */
export async function lockStock({ sql }: Ctx, products: number[], warehouses: number[]) {
  const pairs = [...new Set(products)].flatMap((product_id) => [...new Set(warehouses)].map((warehouse_id) => ({ product_id, warehouse_id })))
    .sort((a, b) => a.product_id - b.product_id || a.warehouse_id - b.warehouse_id)
  for (const p of pairs) await sql`insert into stock_balances ${sql(p)} on conflict do nothing`
  for (const p of pairs) await sql`select 1 from stock_balances where product_id = ${p.product_id} and warehouse_id = ${p.warehouse_id} for no key update`
}

async function record({ sql, user }: Ctx, m: Move, qty: Decimal, value: Decimal) {
  await sql`update stock_balances set qty = qty + ${qty.toString()}, value = value + ${value.toString()} where product_id = ${m.product} and warehouse_id = ${m.warehouse}`
  await sql`insert into stock_moves ${sql({ date: m.date, product_id: m.product, warehouse_id: m.warehouse, qty: qty.toString(), value: value.toString(), source_type: m.source[0], source_id: m.source[1], created_by: user.id })}`
}

export async function stockIn(ctx: Ctx, m: Move & { qty: Num; value: Num }) {
  await record(ctx, m, D(m.qty), r2(m.value))
}

/** Issues at moving-average cost and returns the exact value taken out. Emptying a bin takes its whole value. */
export async function stockOut(ctx: Ctx, m: Move & { qty: Num }): Promise<Decimal> {
  const [b] = await ctx.sql`select b.qty, b.value, p.name, p.sku, w.name as warehouse from stock_balances b join products p on p.id = b.product_id join warehouses w on w.id = b.warehouse_id
    where b.product_id = ${m.product} and b.warehouse_id = ${m.warehouse}`
  if (!b || D(b.qty).lt(m.qty)) {
    const [p] = b ? [b] : await ctx.sql`select sku, name from products where id = ${m.product}`
    fail(`الرصيد غير كافٍ: ${p?.sku} ${p?.name} — المتاح ${D(b?.qty)}، المطلوب ${D(m.qty)}`, `Insufficient stock: ${p?.sku} — available ${D(b?.qty)}, required ${D(m.qty)}`)
  }
  const value = prorate(b!.value, m.qty, b!.qty)
  await record(ctx, m, D(m.qty).neg(), value.neg())
  return value
}
