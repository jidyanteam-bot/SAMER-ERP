import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { D, addDays, can, fail, fourEyes, list, need, nextNumber, one, prorate, r2, route, setting, sum, today, zDate, zId, zList, zPct, zPrice, zQty, zRate, type Ctx, type Num } from '../core.ts'
import type { Row, Tx } from '../db.ts'
import { assertFreeAccounts, inventoryAccount, post, type Line } from '../ledger.ts'
import { fromGross, priceFor } from '../pricing.ts'
import { blockedSite, issue, lockStock, lotFor, lotsByCode, relocate, stockIn, takeLots, type BinQty, type LotQty } from '../stock.ts'
import { notify } from './comms.ts'
import { invoiceQr, issueEInvoice } from './einvoice.ts'
import { holdForInspection, planFor } from './quality.ts'

export type Side = 'sale' | 'purchase'
const cfg = {
  sale: { mod: 'sales', path: 'sales', tag: 'Sales', order: 'SO', invoice: 'INV', credit: 'CN', shipment: 'DN', back: 'SR', ship: 'delivery', ret: 'sale_return', control: 'receivable', tax: 'tax_output', sign: 1 },
  purchase: { mod: 'purchase', path: 'purchases', tag: 'Purchasing', order: 'PO', invoice: 'BILL', credit: 'DBN', shipment: 'GRN', back: 'RTV', ship: 'receipt', ret: 'purchase_return', control: 'payable', tax: 'tax_input', sign: -1 },
} as const

const zOrder = z.object({
  partner_id: zId, warehouse_id: zId, date: zDate.default(today), expected_date: zDate.nullish(), currency: z.string().length(3).nullish(), rate: zRate.nullish(),
  cost_center_id: zId.nullish(), project_id: zId.nullish(), opportunity_id: zId.nullish(), priority: z.coerce.number().int().min(1).max(9).default(5), notes: z.string().max(2000).nullish(),
  lines: z.array(z.object({ product_id: zId, description: z.string().max(500).nullish(), qty: zQty, price: zPrice.nullish(), discount: zPct.default('0'), tax_id: zId.nullish() })).min(1).max(500),
})
const zLotIn = z.object({ code: z.string().trim().min(1).max(60), expiry_date: zDate.nullish(), qty: zQty, damaged: zPrice.default('0') })
export const zCode = z.object({ code: z.string().trim().min(1).max(60), qty: zQty.default('1') })
const zMoveLines = z.object({
  date: zDate.default(today), delivery_note: z.string().max(100).nullish(),
  // receipts: `qty` is everything taken in; the damaged part of it is set aside, not sold. Batches add up to `qty`.
  lines: z.array(z.object({ order_line_id: zId, qty: zQty, damaged_qty: zPrice.default('0'), lots: z.array(zLotIn).max(1000).optional(),
    pick: z.array(zCode).max(1000).optional() })).min(1).optional(), // deliveries: the batches or serial numbers handed over
})
const zInvoice = z.object({
  date: zDate.default(today), due_date: zDate.nullish(), external_ref: z.string().trim().min(1).max(100).nullish(), notes: z.string().max(2000).nullish(),
  lines: z.array(z.object({ order_line_id: zId, qty: zQty, price: zPrice.nullish() })).min(1).optional(),
})
const zDirect = z.object({
  partner_id: zId, date: zDate.default(today), due_date: zDate.nullish(), external_ref: z.string().trim().min(1).max(100).nullish(), currency: z.string().length(3).nullish(), rate: zRate.nullish(),
  notes: z.string().max(2000).nullish(),
  lines: z.array(z.object({ description: z.string().min(1).max(500), account_id: zId, qty: zQty.default('1'), price: zPrice, tax_id: zId.nullish(), cost_center_id: zId.nullish(), project_id: zId.nullish() })).min(1).max(200),
})
const zReturn = z.object({
  date: zDate.default(today), reason: z.string().max(500).nullish(),
  blocked: z.boolean().default(false), // sales: goods came back unfit for sale; purchases: send back goods that were set aside
  lines: z.array(z.object({ invoice_line_id: zId, qty: zQty, lots: z.array(zCode).max(1000).optional() })).min(1), // lots: which batches or serial numbers come back
})

const lineNet = (qty: Num, price: Num, discount: Num = 0) => r2(D(qty).times(price).times(D(100).minus(discount)).div(100))
const taxRate = async (sql: Tx, id?: number | null) => (id ? (await one(sql, sql`select rate from taxes where id = ${id} and active`)).rate as string : '0')

async function partnerFor(sql: Tx, side: Side, id: number) {
  const p = await one(sql, sql`select * from partners where id = ${id}`)
  if (!p.active || !(side === 'sale' ? p.is_customer : p.is_supplier))
    fail(side === 'sale' ? 'الطرف المختار ليس عميلاً نشطاً' : 'الطرف المختار ليس مورداً نشطاً', 'Partner is not active for this kind of document')
  return p
}
export async function fxRate(sql: Tx, currency: string, given?: Num | null) {
  if (currency === (await setting(sql, 'base_currency'))) return '1'
  return given ? String(given) : (await one(sql, sql`select rate from currencies where code = ${currency}`)).rate as string
}

// ───────────── Orders ─────────────
export async function saveOrder(ctx: Ctx, side: Side, body: z.input<typeof zOrder>, id?: number, list?: number | null): Promise<Row> {
  const { sql, user } = ctx
  const b = zOrder.parse(body)
  const partner = await partnerFor(sql, side, b.partner_id)
  const currency = b.currency ?? partner.currency
  const rate = await fxRate(sql, currency, b.rate)
  const lines: Row[] = []
  for (const l of b.lines) {
    const p = await one(sql, sql`select * from products where id = ${l.product_id}`)
    if (!p.active) fail(`المنتج ${p.name} موقوف`, `Product ${p.sku} is inactive`)
    const auto = l.price == null || side === 'purchase' ? await priceFor(sql, { side, partner, product: p, qty: l.qty, currency, rate, date: b.date, list }) : null
    const tax_id = l.tax_id === undefined ? p.tax_id : l.tax_id
    const tax_rate = await taxRate(sql, tax_id)
    const shelf = l.price == null && auto?.gross ? fromGross(auto.gross, l.qty, l.discount, tax_rate) : null
    const price = shelf?.price ?? l.price ?? auto!.price
    const net = shelf?.net ?? lineNet(l.qty, price, l.discount), tax = shelf?.tax ?? r2(net.times(tax_rate).div(100))
    // an order at the contract price counts towards what was committed, whether the price was typed or filled in
    const contract = side === 'purchase' && auto?.contract_line_id && D(price).eq(auto.price) ? { contract_line_id: auto.contract_line_id } : { contract_line_id: null }
    lines.push({ product_id: l.product_id, description: l.description ?? null, qty: l.qty, price, discount: l.discount, tax_id, tax_rate, net: net.toFixed(2), tax: tax.toFixed(2), ...contract })
  }
  const subtotal = sum(lines.map((l) => l.net)), tax_total = sum(lines.map((l) => l.tax))
  const head = {
    partner_id: b.partner_id, warehouse_id: b.warehouse_id, date: b.date, expected_date: b.expected_date ?? null, currency, rate,
    cost_center_id: b.cost_center_id ?? null, project_id: b.project_id ?? null, opportunity_id: b.opportunity_id ?? null, priority: b.priority, notes: b.notes ?? null,
    subtotal: subtotal.toFixed(2), tax_total: tax_total.toFixed(2), total: subtotal.plus(tax_total).toFixed(2),
  }
  let order: Row
  if (id) {
    const cur = await lockOrder(sql, side, id)
    if (cur.status !== 'draft') fail('لا يمكن تعديل الأمر بعد تأكيده', 'Only draft orders can be edited')
    order = (await sql`update orders set ${sql(head)} where id = ${id} returning *`)[0]!
    await sql`delete from order_lines where order_id = ${id}`
  } else {
    order = (await sql`insert into orders ${sql({ ...head, side, number: await nextNumber(sql, cfg[side].order, b.date), created_by: user.id })} returning *`)[0]!
  }
  await sql`insert into order_lines ${sql(lines.map((l) => ({ ...l, order_id: order.id })))}`
  return order
}

const lockOrder = (sql: Tx, side: Side, id: number) => one(sql, sql`select * from orders where id = ${id} and side = ${side} for no key update`)

export async function confirmOrder(ctx: Ctx, side: Side, id: number) {
  const { sql } = ctx
  const o = await lockOrder(sql, side, id)
  if (o.status !== 'draft') fail('الأمر ليس مسودة', 'Order is not a draft')
  const value = r2(D(o.total).times(o.rate))
  let reason: string | null = null
  if (side === 'purchase') {
    const limit = D(await setting(sql, 'po_approval_limit'))
    if (limit.gt(0) && value.gt(limit)) reason = `يتجاوز حد الاعتماد ${limit}`
  } else {
    // lock the customer so two orders cannot both squeeze under the same credit limit
    const p = await one(sql, sql`select * from partners where id = ${o.partner_id} for no key update`)
    if (D(p.credit_limit).gt(0)) {
      const [x] = await sql`select
        coalesce((select sum(base) from open_balances where partner_id = ${p.id} and side = 'sale'), 0)
        + coalesce((select sum((l.net + l.tax) * (l.qty - l.invoiced_qty) / l.qty * o.rate) from order_lines l join orders o on o.id = l.order_id where o.partner_id = ${p.id} and o.side = 'sale' and o.status = 'confirmed'), 0) as exposure`
      const exposure = r2(x!.exposure)
      if (exposure.plus(value).gt(p.credit_limit)) reason = `يتجاوز الحد الائتماني ${D(p.credit_limit)} (التعرض الحالي ${exposure})`
    }
  }
  if (reason) await notify(ctx, { perm: `${cfg[side].mod}:approve`, ar: `${o.number} ينتظر الاعتماد: ${reason}`, en: `${o.number} is waiting for approval`, link: `/${cfg[side].path}/orders/${id}` })
  return (await sql`update orders set status = ${reason ? 'pending' : 'confirmed'}, pending_reason = ${reason} where id = ${id} returning *`)[0]
}

async function refreshOrder(sql: Tx, id: number) {
  await sql`update orders set status = 'done' where id = ${id} and status = 'confirmed' and not exists (select 1 from order_lines where order_id = ${id} and invoiced_qty < qty)`
}

/** Gives stock promised to an order back to everyone; refuses while pickers are working on it. */
export async function releaseAllocations(sql: Tx, where: any) {
  const [w] = await sql`select w.number from allocations a join waves w on w.id = a.wave_id where ${where} limit 1`
  if (w) fail(`الكمية ضمن موجة الصرف ${w.number}؛ أكملها أو ألغها أولاً`, `The stock is in picking wave ${w.number}; finish or cancel it first`)
  await sql`delete from allocations a where ${where}`
}

/** Reduces what is still promised to a demand line after part of it has left. */
export async function consumeAllocation(sql: Tx, id: number, qty: Num) {
  await sql`delete from allocations where id = ${id} and qty <= ${String(qty)}`
  await sql`update allocations set qty = qty - ${String(qty)} where id = ${id}`
}

/** Goods issue / goods receipt: stock quantity, stock value and GL move together. */
type ShipBody = { date: string; delivery_note?: string | null; lines?: { order_line_id: number; qty: string; damaged_qty?: string; lots?: z.output<typeof zLotIn>[]; pick?: ({ code: string; qty: Num } | LotQty)[]; bins?: BinQty[] }[] }
export async function shipOrder(ctx: Ctx, side: Side, id: number, b: ShipBody, wave?: number) {
  const { sql, user } = ctx
  const c = cfg[side]
  const o = await lockOrder(sql, side, id)
  if (o.status !== 'confirmed') fail('يجب تأكيد الأمر أولاً', 'Order must be confirmed first')
  const all = await sql`select l.*, p.type, p.sku, p.track_lots, p.track_serials, p.shelf_life_days, a.id as allocation_id, coalesce(a.qty, 0) as allocated, a.wave_id from order_lines l join products p on p.id = l.product_id left join allocations a on a.order_line_id = l.id where order_id = ${id} order by l.product_id, l.id`
  const picked = pick(all, b.lines, (l) => D(l.qty).minus(l.moved_qty))
  const inWave = picked.find((l) => l.wave_id && l.wave_id !== wave)
  if (inWave) fail(`${inWave.sku}: الكمية ضمن موجة صرف مفتوحة؛ سلّم من الموجة`, `${inWave.sku} is in an open picking wave; ship it from the wave`)
  const damagedOf = (l: Row) => (l.lots?.length ? sum(l.lots.map((x: Row) => x.damaged)) : D(l.damaged_qty))
  if (side === 'purchase') for (const l of picked) if (l.type !== 'service') l.plan = await planFor(sql, l.product_id, 'receipt', o.partner_id)
  const blocked = side === 'purchase' && picked.some((l) => l.plan || damagedOf(l).gt(0)) ? await blockedSite(sql, o.warehouse_id) : null
  await lockStock(ctx, picked.filter((l) => l.type !== 'service').map((l) => l.product_id), blocked ? [o.warehouse_id, blocked] : [o.warehouse_id])
  const [s] = await sql`insert into shipments ${sql({ number: await nextNumber(sql, c.shipment, b.date), kind: c.ship, order_id: id, warehouse_id: o.warehouse_id, date: b.date, delivery_note: b.delivery_note ?? null, wave_id: wave ?? null, created_by: user.id })} returning *`
  const gl: Line[] = []
  const dims = { cc: o.cost_center_id, project: o.project_id }
  for (const l of picked) {
    const move = { product: l.product_id, warehouse: o.warehouse_id, date: b.date, qty: l.take, source: ['shipment', s!.id] as [string, number] }
    let value = D(0), damaged = D(0)
    if (side === 'sale') {
      if (l.type !== 'service') {
        const lots = l.pick?.length ? ('code' in l.pick[0] ? await lotsByCode(sql, l.product_id, l.pick) : l.pick as LotQty[]) : undefined
        value = (await issue(ctx, { ...move, own: l.allocated, wave, lots: l.track_lots ? lots : undefined, bins: l.bins })).value
        if (l.allocation_id) await consumeAllocation(sql, l.allocation_id, l.take)
        gl.push({ account: 'cogs', amount: value, ...dims }, { account: inventoryAccount(l.type), amount: value.neg() })
      }
    } else {
      value = r2(D(l.net).times(l.take).div(l.qty).times(o.rate))
      if (l.type === 'service') gl.push({ account: 'service_expense', amount: value, ...dims })
      else {
        damaged = damagedOf(l)
        if (damaged.gt(l.take)) fail(`${l.sku}: التالف أكبر من المستلم`, `${l.sku}: damaged quantity exceeds the received quantity`)
        const lots: LotQty[] = [], bad: LotQty[] = []
        if (l.track_lots) {
          if (!l.lots?.length) fail(`${l.sku}: رقم التشغيلة مطلوب عند الاستلام`, `${l.sku}: a batch number is required on receipt`)
          if (new Set(l.lots.map((x: Row) => x.code)).size !== l.lots.length) fail(`${l.sku}: تشغيلة مكررة`, `${l.sku}: duplicate batch`)
          for (const x of l.lots) {
            if (D(x.damaged).gt(x.qty)) fail(`${l.sku}: التالف أكبر من المستلم`, `${l.sku}: damaged quantity exceeds the received quantity`)
            const expiry = x.expiry_date ?? (l.shelf_life_days ? addDays(b.date, l.shelf_life_days) : null)
            if (expiry && expiry < b.date && !D(x.damaged).eq(x.qty)) fail(`${l.sku}: التشغيلة ${x.code} منتهية الصلاحية؛ ارفضها أو استلمها كتالف`, `${l.sku}: batch ${x.code} has expired; refuse it or receive it as damaged`)
            const lot = await lotFor(sql, l.product_id, x.code, expiry)
            lots.push({ lot_id: lot.id, qty: x.qty })
            if (D(x.damaged).gt(0)) bad.push({ lot_id: lot.id, qty: x.damaged })
          }
        }
        await stockIn(ctx, { ...move, value, lots })
        if (damaged.gt(0)) await relocate(ctx, { ...move, qty: damaged, to: blocked!, expired: true, ...(l.track_lots && { lots: bad }) })
        if (l.plan) await holdForInspection(ctx, l.plan, { ...move, partner: o.partner_id, qty: l.take.minus(damaged), lots: lots.map((x) => ({ lot_id: x.lot_id, qty: D(x.qty).minus(bad.find((y) => y.lot_id === x.lot_id)?.qty ?? 0) })).filter((x) => x.qty.gt(0)) })
        gl.push({ account: inventoryAccount(l.type), amount: value })
      }
      gl.push({ account: 'grni', amount: value.neg(), partner: o.partner_id })
    }
    await sql`insert into shipment_lines ${sql({ shipment_id: s!.id, order_line_id: l.id, product_id: l.product_id, qty: l.take.toString(), value: value.toFixed(2), damaged_qty: damaged.toString() })}`
    await sql`update order_lines set moved_qty = moved_qty + ${l.take.toString()}, moved_value = moved_value + ${value.toFixed(2)} where id = ${l.id}`
  }
  await post(ctx, { date: b.date, memo: `${side === 'sale' ? 'تسليم' : 'استلام'} ${s!.number} — ${o.number}`, source: ['shipment', s!.id], lines: gl })
  return s!
}

/** Batches of a product that an order moved in (+1) or out (−1), net of what already came back. */
const orderLots = (sql: Tx, order: number, product: number, sign: 1 | -1) => sql`select lm.lot_id, sum(lm.qty) * ${sign}::int as qty from lot_moves lm join stock_moves m on m.id = lm.move_id join shipments s on m.source_type = 'shipment' and s.id = m.source_id
  where s.order_id = ${order} and m.product_id = ${product} group by lm.lot_id having sum(lm.qty) * ${sign}::int > 0 order by lm.lot_id`

function pick(all: Row[], wanted: { order_line_id: number; qty: string }[] | undefined, open: (l: Row) => ReturnType<typeof D>): Row[] {
  if (!wanted) {
    const rest = all.filter((l) => open(l).gt(0)).map((l) => ({ ...l, take: open(l) }))
    return rest.length ? rest : fail('لا توجد كميات متبقية', 'Nothing left to process')
  }
  if (new Set(wanted.map((w) => w.order_line_id)).size !== wanted.length) fail('سطر مكرر', 'Duplicate line')
  return all.flatMap((l) => {
    const w = wanted.find((x) => x.order_line_id === l.id)
    if (!w) return []
    if (D(w.qty).gt(open(l))) fail(`الكمية ${D(w.qty)} تتجاوز المتبقي ${open(l)}`, `Quantity ${D(w.qty)} exceeds the open ${open(l)}`)
    const { price, damaged_qty, lots, pick, bins } = w as Row
    return [{ ...l, take: D(w.qty), newPrice: price, damaged_qty, lots, pick, bins }]
  }).concat(wanted.some((w) => !all.find((l) => l.id === w.order_line_id)) ? fail('سطر لا ينتمي للأمر', 'Line does not belong to this order') : [])
}

// ───────────── Invoices ─────────────
type InvLine = Row & { qty: Num; price: Num; net: string; tax: string }
async function insertInvoice(ctx: Ctx, side: Side, h: { kind: 'invoice' | 'credit'; origin: string; partner: Row; date: string; due_date?: string | null; external_ref?: string | null; currency: string; rate: string; order_id?: number; credited_id?: number; notes?: string | null }, lines: InvLine[]) {
  const { sql, user } = ctx
  const subtotal = sum(lines.map((l) => l.net)), tax_total = sum(lines.map((l) => l.tax))
  // convert per line so that the GL lines add up to the base total to the cent
  const base_net = sum(lines.map((l) => r2(D(l.net).times(h.rate)))), base_tax = sum(lines.map((l) => r2(D(l.tax).times(h.rate))))
  const due = h.due_date ?? addDays(h.date, h.partner.payment_days)
  if (due < h.date) fail('تاريخ الاستحقاق قبل تاريخ الفاتورة', 'Due date is before the invoice date')
  const [inv] = await sql`insert into invoices ${sql({
    number: await nextNumber(sql, h.kind === 'credit' ? cfg[side].credit : cfg[side].invoice, h.date), side, kind: h.kind, origin: h.origin, order_id: h.order_id ?? null, credited_id: h.credited_id ?? null,
    partner_id: h.partner.id, date: h.date, due_date: due, external_ref: h.external_ref ?? null, currency: h.currency, rate: h.rate,
    subtotal: subtotal.toFixed(2), tax_total: tax_total.toFixed(2), total: subtotal.plus(tax_total).toFixed(2),
    base_net: base_net.toFixed(2), base_tax: base_tax.toFixed(2), base_total: base_net.plus(base_tax).toFixed(2), notes: h.notes ?? null, created_by: user.id,
  })} returning *`
  await sql`insert into invoice_lines ${sql(lines.map((l) => ({
    invoice_id: inv!.id, order_line_id: l.order_line_id ?? null, product_id: l.product_id ?? null, description: l.description, account_id: l.account_id ?? null,
    cost_center_id: l.cost_center_id ?? null, project_id: l.project_id ?? null, qty: String(l.qty), price: String(l.price), discount: String(l.discount ?? 0), tax_rate: String(l.tax_rate), net: l.net, tax: l.tax,
  })))}`
  return inv!
}
const priced = (l: Row, qty: Num, price: Num): InvLine => {
  const net = lineNet(qty, price, l.discount ?? 0)
  return { ...l, qty: String(qty), price: String(price), net: net.toFixed(2), tax: r2(net.times(l.tax_rate).div(100)).toFixed(2) } as InvLine
}

export async function invoiceOrder(ctx: Ctx, side: Side, id: number, body: z.input<typeof zInvoice>) {
  const { sql, user } = ctx
  const b = zInvoice.parse(body)
  const o = await lockOrder(sql, side, id)
  if (!['confirmed', 'done'].includes(o.status)) fail('الأمر غير مؤكد', 'Order is not confirmed')
  const partner = await one(sql, sql`select * from partners where id = ${o.partner_id}`)
  if (side === 'purchase' && !b.external_ref) fail('رقم فاتورة المورد مطلوب', 'Supplier invoice number is required')
  const all = await sql`select l.*, p.type, p.name from order_lines l join products p on p.id = l.product_id where order_id = ${id} order by l.id`
  // three-way match: only quantities actually delivered/received can be invoiced
  const picked = pick(all, b.lines, (l) => D(l.moved_qty).minus(l.invoiced_qty))
  const gl: Line[] = [], lines: InvLine[] = []
  for (const l of picked) {
    const price = l.newPrice ?? l.price
    if (!D(price).eq(l.price)) {
      if (side === 'sale') fail('السعر يحدده أمر البيع', 'Price is fixed by the sales order')
      const tolerance = D(await setting(sql, 'price_tolerance_pct'))
      if (D(price).minus(l.price).abs().gt(D(l.price).times(tolerance).div(100)) && !can(user, 'purchase:approve'))
        fail(`فرق السعر يتجاوز التفاوت المسموح ${tolerance}% ويتطلب صلاحية الاعتماد`, `Price difference exceeds the ${tolerance}% tolerance and needs approval permission`, 403)
    }
    const il = priced({ order_line_id: l.id, product_id: l.product_id, description: l.description ?? l.name, discount: l.discount, tax_rate: l.tax_rate, cost_center_id: o.cost_center_id, project_id: o.project_id }, l.take, price)
    if (l.take.eq(l.qty) && D(price).eq(l.price)) { il.net = l.net; il.tax = l.tax } // the invoice repeats what the order said, to the cent
    lines.push(il)
    const net = r2(D(il.net).times(o.rate))
    const dims = { cc: o.cost_center_id, project: o.project_id }
    let relief = D(0)
    if (side === 'sale') gl.push({ account: l.type === 'service' ? 'revenue_services' : 'revenue_goods', amount: net.neg(), ...dims })
    else {
      relief = prorate(D(l.moved_value).minus(l.relieved_value), l.take, D(l.moved_qty).minus(l.invoiced_qty))
      gl.push({ account: 'grni', amount: relief, partner: o.partner_id }, { account: 'price_variance', amount: net.minus(relief), ...dims })
    }
    await sql`update order_lines set invoiced_qty = invoiced_qty + ${l.take.toString()}, relieved_value = relieved_value + ${relief.toFixed(2)} where id = ${l.id}`
  }
  const inv = await insertInvoice(ctx, side, { kind: 'invoice', origin: 'order', partner, date: b.date, due_date: b.due_date, external_ref: b.external_ref, currency: o.currency, rate: o.rate, order_id: id, notes: b.notes }, lines)
  await postInvoice(ctx, inv, gl)
  await refreshOrder(sql, id)
  return inv
}

async function postInvoice(ctx: Ctx, inv: Row, gl: Line[]) {
  const c = cfg[inv.side as Side]
  const s = c.sign * (inv.kind === 'credit' ? -1 : 1)
  await post(ctx, {
    date: inv.date, memo: `${inv.kind === 'credit' ? 'إشعار' : 'فاتورة'} ${inv.number}${inv.external_ref ? ` (${inv.external_ref})` : ''}`, source: ['invoice', inv.id],
    lines: [{ account: c.control, amount: D(inv.base_total).times(s), partner: inv.partner_id }, { account: c.tax, amount: D(inv.base_tax).times(-s) }, ...gl],
  })
  if (inv.side === 'sale') await issueEInvoice(ctx, inv)
}

/** Invoice without an order: expenses, opening balances, asset purchases, project billing. */
export async function directInvoice(ctx: Ctx, side: Side, body: z.input<typeof zDirect>, origin: 'direct' | 'asset' | 'project' = 'direct') {
  const { sql } = ctx
  const b = zDirect.parse(body)
  const partner = await partnerFor(sql, side, b.partner_id)
  if (origin === 'direct') await assertFreeAccounts(sql, b.lines.map((l) => l.account_id), false)
  const currency = b.currency ?? partner.currency
  const rate = await fxRate(sql, currency, b.rate)
  const lines: InvLine[] = []
  for (const l of b.lines) lines.push(priced({ ...l, tax_rate: await taxRate(sql, l.tax_id) }, l.qty, l.price))
  const inv = await insertInvoice(ctx, side, { kind: 'invoice', origin, partner, date: b.date, due_date: b.due_date, external_ref: b.external_ref, currency, rate, notes: b.notes }, lines)
  await postInvoice(ctx, inv, lines.map((l) => ({ account: l.account_id, amount: r2(D(l.net).times(rate)).times(-cfg[side].sign), cc: l.cost_center_id, project: l.project_id, memo: l.description })))
  return inv
}

/** Return against an invoice: goods move back, a credit note is raised and applied to what is still open. */
export async function returnInvoice(ctx: Ctx, side: Side, id: number, b: z.output<typeof zReturn>) {
  const { sql, user } = ctx
  const c = cfg[side]
  const src = await one(sql, sql`select * from invoices where id = ${id} and side = ${side} and kind = 'invoice'`)
  if (src.origin === 'asset') fail('استخدم استبعاد الأصل بدلاً من المرتجع', 'Dispose of the asset instead of returning it')
  if (b.date < src.date) fail('تاريخ المرتجع قبل تاريخ الفاتورة', 'Return date is before the invoice date')
  // lock order first, then invoice: same order as every other flow
  const order = src.order_id ? await lockOrder(sql, side, src.order_id) : null
  await sql`select 1 from invoices where id = ${id} for no key update`
  const partner = await one(sql, sql`select * from partners where id = ${src.partner_id}`)
  const all = await sql`select l.*, p.type, p.sku, p.track_lots, p.track_serials from invoice_lines l left join products p on p.id = l.product_id where invoice_id = ${id} order by l.product_id, l.id`
  if (new Set(b.lines.map((l) => l.invoice_line_id)).size !== b.lines.length) fail('سطر مكرر', 'Duplicate line')
  const stocked = b.lines.map((w) => all.find((l) => l.id === w.invoice_line_id)).filter((l) => l?.product_id && l.type !== 'service')
  let ship: Row | undefined
  if (stocked.length) {
    const site = b.blocked ? await blockedSite(sql, order!.warehouse_id) : order!.warehouse_id
    await lockStock(ctx, stocked.map((l) => l!.product_id), [site])
    ship = (await sql`insert into shipments ${sql({ number: await nextNumber(sql, c.back, b.date), kind: c.ret, order_id: order!.id, warehouse_id: site, date: b.date, created_by: user.id })} returning *`)[0]
  }
  const lines: InvLine[] = [], gl: Line[] = [], stockGl: Line[] = []
  for (const l of all) {
    const w = b.lines.find((x) => x.invoice_line_id === l.id)
    if (!w) continue
    const open = D(l.qty).minus(l.returned_qty)
    if (D(w.qty).gt(open)) fail(`الكمية المرتجعة تتجاوز المتاح ${open}`, `Return quantity exceeds the returnable ${open}`)
    const net = prorate(D(l.net).minus(l.returned_net), w.qty, open), tax = prorate(D(l.tax).minus(l.returned_tax), w.qty, open)
    await sql`update invoice_lines set returned_qty = returned_qty + ${w.qty}, returned_net = returned_net + ${net.toFixed(2)}, returned_tax = returned_tax + ${tax.toFixed(2)} where id = ${l.id}`
    lines.push({ ...l, qty: w.qty, price: l.price, net: net.toFixed(2), tax: tax.toFixed(2) })
    const base = r2(net.times(src.rate))
    const dims = { cc: l.cost_center_id, project: l.project_id }
    if (l.account_id) gl.push({ account: l.account_id, amount: base.times(c.sign), ...dims })
    else if (side === 'sale') gl.push({ account: 'sales_returns', amount: base, ...dims })
    else gl.push({ account: l.type === 'service' ? 'service_expense' : 'price_variance', amount: base.neg(), ...dims })
    if (!l.order_line_id) continue
    const [ol] = await sql`select * from order_lines where id = ${l.order_line_id}`
    let value = D(0)
    // batches this order moved and that have not come back yet
    const moved = ship && l.track_lots ? await orderLots(sql, order!.id, l.product_id, side === 'sale' ? -1 : 1) : []
    const named = l.track_lots && w.lots?.length ? await lotsByCode(sql, l.product_id, w.lots) : null
    for (const x of named ?? []) if (D(moved.find((y) => y.lot_id === x.lot_id)?.qty).lt(x.qty)) fail(`${l.sku}: تشغيلة أو رقم تسلسلي لم يخرج في هذا الأمر`, `${l.sku}: a batch or serial number that this order did not move`)
    if (named && !sum(named.map((x) => x.qty)).eq(w.qty)) fail(`${l.sku}: مجموع التشغيلات لا يساوي الكمية`, `${l.sku}: batches do not add up to the quantity`)
    if (l.track_serials && !named && !sum(moved.map((x) => x.qty)).eq(w.qty)) fail(`${l.sku}: حدّد الأرقام التسلسلية المرتجعة`, `${l.sku}: say which serial numbers come back`)
    if (ship && l.type !== 'service') {
      const move = { product: l.product_id, warehouse: ship.warehouse_id, date: b.date, qty: w.qty, source: ['shipment', ship.id] as [string, number] }
      if (side === 'sale') {
        // comes back at the cost it left with
        value = prorate(D(ol!.moved_value).minus(ol!.returned_value), w.qty, D(ol!.moved_qty).minus(ol!.returned_qty))
        // tracked goods return into the very batches they were delivered from
        const lots = l.track_lots ? named ?? takeLots(moved, w.qty) ?? [{ lot_id: (await lotFor(sql, l.product_id, ship.number)).id, qty: w.qty }] : []
        await stockIn(ctx, { ...move, value, lots })
        stockGl.push({ account: inventoryAccount(l.type), amount: value }, { account: 'cogs', amount: value.neg(), ...dims })
      } else {
        const lots = named ?? (l.track_serials ? takeLots(moved, w.qty) ?? undefined : undefined)
        value = (await issue(ctx, { ...move, prefer: moved.map((x) => x.lot_id as number), lots, expired: true })).value
        stockGl.push({ account: inventoryAccount(l.type), amount: value.neg() }, { account: 'price_variance', amount: value, ...dims })
      }
      await sql`insert into shipment_lines ${sql({ shipment_id: ship.id, order_line_id: ol!.id, product_id: l.product_id, qty: w.qty, value: value.toFixed(2) })}`
    }
    await sql`update order_lines set returned_qty = returned_qty + ${w.qty}, returned_value = returned_value + ${value.toFixed(2)} where id = ${ol!.id}`
  }
  if (lines.length !== b.lines.length) fail('سطر لا ينتمي للفاتورة', 'Line does not belong to this invoice')
  const cn = await insertInvoice(ctx, side, { kind: 'credit', origin: src.origin, partner, date: b.date, due_date: b.date, currency: src.currency, rate: src.rate, order_id: src.order_id, credited_id: id, notes: b.reason }, lines)
  await postInvoice(ctx, cn, gl)
  if (ship) await post(ctx, { date: b.date, memo: `مرتجع ${ship.number} — ${src.number}`, source: ['shipment', ship.id], lines: stockGl })
  const amount = [D(cn.total), D(src.total).minus(src.settled)].reduce((a, x) => (x.lt(a) ? x : a))
  if (amount.gt(0)) {
    const invoice_base = await settle(sql, id, amount), credit_base = await settle(sql, cn.id, amount)
    await sql`insert into settlements ${sql({ invoice_id: id, credit_id: cn.id, amount: amount.toFixed(2), invoice_base: invoice_base.toFixed(2), credit_base: credit_base.toFixed(2) })}`
    const d = invoice_base.minus(credit_base).times(c.sign) // at most a rounding cent
    await post(ctx, { date: b.date, memo: `فرق تقريب ${cn.number}`, source: ['invoice', cn.id], lines: [{ account: c.control, amount: d.neg(), partner: partner.id }, { account: 'fx_difference', amount: d }] })
  }
  return cn
}

/** Marks part of an invoice as settled; returns the company-currency value it was carried at. */
export async function settle(sql: Tx, invoiceId: number, amount: Num) {
  const i = await one(sql, sql`select * from invoices where id = ${invoiceId} for no key update`)
  const open = D(i.total).minus(i.settled)
  if (D(amount).gt(open)) fail(`المبلغ يتجاوز المتبقي على ${i.number}: ${open}`, `Amount exceeds the open balance of ${i.number}: ${open}`)
  const base = prorate(D(i.base_total).minus(i.settled_base), amount, open)
  await sql`update invoices set settled = settled + ${String(amount)}, settled_base = settled_base + ${base.toFixed(2)} where id = ${invoiceId}`
  return base
}

// ───────────── Routes ─────────────
export function tradeRoutes(app: FastifyInstance) {
  for (const side of ['sale', 'purchase'] as const) {
    const { mod, path, tag } = cfg[side]
    const read = `${mod}:read`, write = `${mod}:write`, approve = `${mod}:approve`
    const orders = (sql: Tx) => sql`select o.*, p.name as partner, u.name as creator, r.number as requisition from orders o join partners p on p.id = o.partner_id left join requisitions r on r.id = o.requisition_id left join users u on u.id = o.created_by where o.side = ${side}`

    route(app, { method: 'GET', url: `/${path}/orders`, perm: read, tag, summary: 'List orders', query: zList }, ({ sql, query }) => list(sql, orders(sql), query, { search: ['number', 'partner', 'notes'], filters: ['status', 'partner_id', 'project_id'] }))
    route(app, { method: 'GET', url: `/${path}/orders/:id`, perm: read, tag, summary: 'Order with lines and document flow' }, async ({ sql, id }) => {
      const order = await one(sql, sql`select * from (${orders(sql)}) x where id = ${id}`)
      const [lines, shipments, invoices, payments] = await Promise.all([
        sql`select l.*, p.sku, p.name as product, p.uom, p.type, p.track_lots, p.track_serials, p.shelf_life_days, coalesce(b.qty, 0) as on_hand, coalesce(a.qty, 0) as allocated from order_lines l join products p on p.id = l.product_id left join allocations a on a.order_line_id = l.id left join stock_balances b on b.product_id = l.product_id and b.warehouse_id = ${order.warehouse_id} where order_id = ${id} order by l.id`,
        sql`select s.*, (select sum(value) from shipment_lines where shipment_id = s.id) as value, (select sum(damaged_qty) from shipment_lines where shipment_id = s.id) as damaged,
          (select string_agg(distinct t.code, ', ') from stock_moves m join lot_moves lm on lm.move_id = m.id join lots t on t.id = lm.lot_id where m.source_type = 'shipment' and m.source_id = s.id) as lots from shipments s where order_id = ${id} order by id`,
        sql`select id, number, kind, date, due_date, total, settled, currency from invoices where order_id = ${id} order by id`,
        sql`select p.id, p.number, p.date, p.status, a.amount, p.currency, i.number as invoice from payment_allocations a join payments p on p.id = a.payment_id join invoices i on i.id = a.invoice_id where i.order_id = ${id} order by p.id`,
      ])
      const entries = await sql`select e.id, e.number, e.date, e.memo, (select sum(debit) from journal_lines where entry_id = e.id) as total from journal_entries e
        where (source_type = 'shipment' and source_id = any(${shipments.map((s) => s.id)}::int[])) or (source_type = 'invoice' and source_id = any(${invoices.map((s) => s.id)}::int[])) or (source_type = 'payment' and source_id = any(${payments.map((s) => s.id)}::int[])) order by e.id`
      return { ...order, lines, flow: { shipments, invoices, payments, entries } }
    })
    route(app, { method: 'GET', url: `/${path}/price`, perm: read, tag, summary: 'Price that applies to a partner, quantity and date', query: z.object({ partner_id: zId, product_id: zId, qty: zQty.default('1'), currency: z.string().length(3).optional(), date: zDate.default(today) }) }, async ({ sql, query: q }) => {
      const partner = await one(sql, sql`select * from partners where id = ${q.partner_id}`), product = await one(sql, sql`select * from products where id = ${q.product_id}`), currency = q.currency ?? partner.currency
      return priceFor(sql, { side, partner, product, qty: q.qty, currency, rate: await fxRate(sql, currency), date: q.date })
    })
    route(app, { method: 'POST', url: `/${path}/orders`, perm: write, tag, summary: 'Create order', body: zOrder }, (c) => saveOrder(c, side, c.body))
    route(app, { method: 'PUT', url: `/${path}/orders/:id`, perm: write, tag, summary: 'Edit draft order', body: zOrder }, (c) => saveOrder(c, side, c.body, c.id))
    route(app, { method: 'POST', url: `/${path}/orders/:id/confirm`, perm: write, tag, summary: 'Confirm (may require approval)' }, (c) => confirmOrder(c, side, c.id))
    route(app, { method: 'POST', url: `/${path}/orders/:id/approve`, perm: approve, tag, summary: 'Approve a pending order' }, async (c) => {
      const o = await lockOrder(c.sql, side, c.id)
      if (o.status !== 'pending') fail('الأمر لا ينتظر الاعتماد', 'Order is not awaiting approval')
      await fourEyes(c, o.created_by)
      return (await c.sql`update orders set status = 'confirmed', approved_by = ${c.user.id} where id = ${c.id} returning *`)[0]
    })
    route(app, { method: 'POST', url: `/${path}/orders/:id/cancel`, perm: write, tag, summary: 'Cancel, or close the undelivered remainder' }, async ({ sql, id }) => {
      const o = await lockOrder(sql, side, id)
      if (!['draft', 'pending', 'confirmed'].includes(o.status)) fail('لا يمكن إلغاء هذا الأمر', 'This order cannot be cancelled')
      const [t] = await sql`select coalesce(sum(moved_qty), 0) as moved, coalesce(sum(moved_qty - invoiced_qty), 0) as uninvoiced from order_lines where order_id = ${id}`
      if (D(t!.uninvoiced).gt(0)) fail('توجد كميات منفذة غير مفوترة؛ أصدر الفاتورة أولاً', 'Some moved quantities are not invoiced yet; invoice them first')
      await releaseAllocations(sql, sql`a.order_line_id in (select id from order_lines where order_id = ${id})`)
      return (await sql`update orders set status = ${D(t!.moved).gt(0) ? 'done' : 'cancelled'} where id = ${id} returning *`)[0]
    })
    route(app, { method: 'POST', url: `/${path}/orders/:id/ship`, perm: 'inventory:write', tag, summary: side === 'sale' ? 'Deliver goods' : 'Receive goods', body: zMoveLines }, (c) => shipOrder(c, side, c.id, c.body))
    route(app, { method: 'POST', url: `/${path}/orders/:id/invoice`, perm: write, tag, summary: 'Invoice moved quantities', body: zInvoice }, (c) => invoiceOrder(c, side, c.id, c.body))

    const invoices = (sql: Tx) => sql`select i.*, p.name as partner, i.total - i.settled as open, o.number as order_number,
      case when i.settled = i.total then 'paid' when i.due_date < ${today()} then 'overdue' when i.settled > 0 then 'partial' else 'open' end as status
      from invoices i join partners p on p.id = i.partner_id left join orders o on o.id = i.order_id where i.side = ${side}`
    route(app, { method: 'GET', url: `/${path}/invoices`, perm: read, tag, summary: 'List invoices and credit notes', query: zList }, ({ sql, query }) => list(sql, invoices(sql), query, { search: ['number', 'partner', 'external_ref', 'order_number'], filters: ['status', 'partner_id', 'kind', 'currency'] }))
    route(app, { method: 'GET', url: `/${path}/invoices/:id`, perm: read, tag, summary: 'Invoice details' }, async ({ sql, id }) => {
      const inv = await one(sql, sql`select * from (${invoices(sql)}) x where id = ${id}`)
      const partner = await one(sql, sql`select name, tax_number, address, phone, email from partners where id = ${inv.partner_id}`)
      return {
        ...inv, partner_info: partner,
        lines: await sql`select l.*, p.sku, p.track_lots, p.track_serials, a.code as account_code from invoice_lines l left join products p on p.id = l.product_id left join accounts a on a.id = l.account_id where invoice_id = ${id} order by l.id`,
        einvoice: (await sql`select icv, uuid, hash, qr from einvoices where invoice_id = ${id}`)[0] ?? null,
        qr: side === 'sale' ? await invoiceQr(sql, inv) : null,
        payments: await sql`select p.number, a.date, p.status, a.amount from payment_allocations a join payments p on p.id = a.payment_id where a.invoice_id = ${id} order by p.id`,
      }
    })
    route(app, { method: 'POST', url: `/${path}/invoices`, perm: write, tag, summary: 'Direct invoice (no order)', body: zDirect }, (c) => directInvoice(c, side, c.body))
    route(app, { method: 'POST', url: `/${path}/invoices/:id/return`, perm: write, tag, summary: 'Return goods and raise a credit note', body: zReturn }, (c) => { need(c.user, 'inventory:write'); return returnInvoice(c, side, c.id, c.body) })
  }
}
