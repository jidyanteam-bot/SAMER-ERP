import { D, r2, setting, type Num } from './core.ts'
import type { Row, Tx } from './db.ts'

type Ask = { side: 'sale' | 'purchase'; partner: Row; product: Row; qty: Num; currency: string; rate: Num; date: string; list?: number | null }
export type Price = { price: string; gross?: string; source: 'contract' | 'list' | 'product'; contract_line_id?: number }

/**
 * The price nobody typed: a supplier contract or the customer's price list if one applies
 * (the best quantity break wins), otherwise the price on the product card, converted when the document is in another currency.
 */
export async function priceFor(sql: Tx, a: Ask): Promise<Price> {
  if (a.side === 'purchase') {
    const [c] = await sql`select l.id, l.price from contract_lines l join contracts c on c.id = l.contract_id where c.partner_id = ${a.partner.id} and c.status = 'active' and c.currency = ${a.currency}
      and l.product_id = ${a.product.id} and l.min_qty <= ${String(a.qty)} and ${a.date}::date between c.start_date and c.end_date order by l.price, l.id limit 1`
    if (c) return { price: c.price, source: 'contract', contract_line_id: c.id }
  } else {
    const list = a.list ?? a.partner.price_list_id
    const [i] = list ? await sql`select i.price, l.includes_tax from price_list_items i join price_lists l on l.id = i.price_list_id where l.id = ${list} and l.active and l.currency = ${a.currency} and i.product_id = ${a.product.id}
      and i.min_qty <= ${String(a.qty)} and (l.valid_from is null or l.valid_from <= ${a.date}) and (l.valid_to is null or l.valid_to >= ${a.date}) order by i.min_qty desc limit 1` : []
    if (i) return i.includes_tax ? { price: i.price, gross: i.price, source: 'list' } : { price: i.price, source: 'list' }
  }
  const own = a.side === 'sale' ? a.product.sale_price : a.product.purchase_price
  return { price: a.currency === (await setting(sql, 'base_currency')) ? own : D(own).div(a.rate).toDecimalPlaces(4).toString(), source: 'product' }
}

/** Net and tax of a line whose shelf price already contains the tax: the customer pays exactly the shelf price. */
export function fromGross(gross: Num, qty: Num, discount: Num, taxRate: Num) {
  const total = r2(D(gross).times(qty).times(D(100).minus(discount)).div(100))
  const net = r2(total.div(D(taxRate).div(100).plus(1)))
  return { price: D(gross).div(D(taxRate).div(100).plus(1)).toDecimalPlaces(4).toString(), net, tax: total.minus(net) }
}
